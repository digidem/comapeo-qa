import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import { Adb, parseVersionName } from './adb.ts'
import { type Crash, parseCrashes } from './crash.ts'
import {
	ClearDataNotAllowed,
	PhoneNotReady,
	StepFailed,
	UnknownScenario,
	WrongPhoneCount,
} from './errors.ts'
import { deviceName, roleLabel, timestamp } from './names.ts'
import { MaestroPhone } from './phone.ts'
import { inspectPhone } from './phones.ts'
import { writeReport } from './report.ts'
import { createContext, type Scenario, type StepRecord } from './scenario.ts'
import { exchange } from './scenarios/exchange.ts'
import { invite } from './scenarios/invite.ts'
import { map } from './scenarios/map.ts'
import {
	threePhone,
	threePhoneMap,
	threePhoneSync,
} from './scenarios/three-phone.ts'
import { maestroLaunch, requireTools, type Toolset } from './tools/resolve.ts'
import { atLeast } from './version.ts'

export const scenarios: Record<string, Scenario<Record<string, unknown>>> = {
	invite,
	exchange,
	map,
	[threePhoneSync.id]: threePhoneSync,
	[threePhoneMap.id]: threePhoneMap,
	[threePhone.id]: threePhone,
}

/** App ids that may hold real user data. */
export const PRODUCTION_APP_IDS = new Set(['com.comapeo'])

export const defaultFlowsDir = fileURLToPath(
	new URL('../flows', import.meta.url),
)

export interface RunOptions {
	scenario: string
	serials: string[]
	appId: string
	allowClearData?: boolean
	outRoot: string
	flowsDir?: string
	/** Tools to use; found with requireTools() when absent. */
	tools?: Toolset
	ignoreInstalled?: boolean
	scenarioOptions?: Record<string, unknown>
	/** Receives progress; defaults to plain lines on stdout. */
	onEvent?: (event: RunEvent) => void
}

export interface PhoneInfo {
	label: string
	/** Device name typed in onboarding, new each run. */
	name: string
	serial: string
	manufacturer: string
	model: string
	android: string
	appVersion: string
	/** Names the owner gave the phone; scrubbed from reports, like `ip`. */
	ownerNames: string[]
	ip?: string
	/** Phone clock at the start, seconds since the epoch, for its crash log. */
	clockAtStart: number
}

export interface PhoneCrash extends Crash {
	phone: string
}

export interface RunResult {
	ok: boolean
	scenario: string
	title: string
	appId: string
	started: string
	finished: string
	outDir: string
	steps: StepRecord[]
	phones: PhoneInfo[]
	failures: string[]
	crashes: PhoneCrash[]
	warnings: string[]
	tools: Toolset
	report?: { html: string; zip: string }
}

export type RunEvent =
	| { type: 'tools'; tools: Toolset }
	| { type: 'phones'; phones: PhoneInfo[]; appId: string }
	| { type: 'warning'; message: string }
	| { type: 'log'; message: string }
	| { type: 'step-start'; phone: PhoneInfo; flow: string }
	| { type: 'step'; phone: PhoneInfo; step: StepRecord }
	| { type: 'crash'; phone: PhoneInfo; crash: Crash }
	| { type: 'done'; result: RunResult }

/** "Phone B (Motorola moto x4)" */
function phoneTitle(
	p: Pick<PhoneInfo, 'label' | 'manufacturer' | 'model'>,
): string {
	const maker = p.manufacturer
		? `${p.manufacturer[0]?.toUpperCase()}${p.manufacturer.slice(1)}`
		: ''
	const model =
		maker && !p.model.toLowerCase().startsWith(maker.toLowerCase())
			? `${maker} ${p.model}`
			: p.model
	return `Phone ${p.label} (${model})`
}

export const clockTime = (epochSeconds: number) =>
	new Date(epochSeconds * 1000).toTimeString().slice(0, 8)

/** Read supported.json next to the flows; undefined when there is none. */
export async function supportedVersions(
	flowsDir: string,
): Promise<{ minVersion: string } | undefined> {
	try {
		const raw = JSON.parse(
			await readFile(path.join(flowsDir, 'supported.json'), 'utf8'),
		) as { minVersion?: unknown }
		return typeof raw.minVersion === 'string'
			? { minVersion: raw.minVersion }
			: undefined
	} catch {
		return undefined
	}
}

export function versionWarning(
	version: string,
	supported: { minVersion: string } | undefined,
): string | undefined {
	if (!supported || atLeast(version, supported.minVersion)) return undefined
	return `CoMapeo ${version} is older than the tests support (${supported.minVersion} and later). Steps may fail because the app looks different, not because of a bug.`
}

export async function runScenario(opts: RunOptions): Promise<RunResult> {
	const emit = opts.onEvent ?? linePrinter(console.log)
	const scenario = scenarios[opts.scenario]
	if (!scenario) throw new UnknownScenario({ id: opts.scenario })
	const { min, max } = scenario.phones
	if (opts.serials.length < min || opts.serials.length > max)
		throw new WrongPhoneCount({
			id: scenario.id,
			need: min === max ? String(min) : `${min}–${max}`,
			got: String(opts.serials.length),
		})
	if (PRODUCTION_APP_IDS.has(opts.appId) && !opts.allowClearData)
		throw new ClearDataNotAllowed({ appId: opts.appId })

	const tools =
		opts.tools ??
		(await requireTools({ ignoreInstalled: opts.ignoreInstalled ?? false }))
	emit({ type: 'tools', tools })
	const maestro = maestroLaunch(tools)
	const adb = new Adb(tools.adb.path)
	const attached = await adb.devices()
	for (const serial of opts.serials) {
		const device = attached.find((d) => d.serial === serial)
		if (!device) throw new PhoneNotReady({ serial, reason: 'not connected' })
		if (device.state !== 'device')
			throw new PhoneNotReady({
				serial,
				reason: `adb state is ${device.state}`,
			})
	}

	const started = new Date()
	const outDir = path.resolve(
		opts.outRoot,
		`${timestamp(started)}-${scenario.id}`,
	)
	await mkdir(outDir, { recursive: true })
	const flowsDir = opts.flowsDir ?? defaultFlowsDir

	const phones = opts.serials.map((serial, i) => {
		const label = roleLabel(i)
		return new MaestroPhone({
			serial,
			label,
			name: deviceName(label),
			appId: opts.appId,
			flowsDir,
			outDir,
			maestro,
			adb,
		})
	})

	const info: PhoneInfo[] = []
	for (const phone of phones) {
		const appVersion = parseVersionName(
			await adb.shell(phone.serial, ['dumpsys', 'package', opts.appId]),
		)
		if (!appVersion)
			throw new PhoneNotReady({
				serial: phone.serial,
				reason: `${opts.appId} is not installed`,
			})
		const facts = await inspectPhone(adb, phone.serial)
		const clock = Number(
			(await adb.shell(phone.serial, ['date', '+%s'])).trim(),
		)
		info.push({
			label: phone.label,
			name: phone.name,
			serial: phone.serial,
			manufacturer: facts.manufacturer,
			model: facts.model,
			android: facts.android,
			appVersion,
			ownerNames: facts.ownerNames,
			...(facts.wifi ? { ip: facts.wifi.ip } : {}),
			clockAtStart: clock,
		})
	}
	emit({ type: 'phones', phones: info, appId: opts.appId })
	const byLabel = new Map(info.map((p) => [p.label, p]))
	const phoneOf = (label: string) => byLabel.get(label) as PhoneInfo
	const warnings: string[] = []
	const supported = await supportedVersions(flowsDir)
	const warn = (message: string) => {
		warnings.push(message)
		emit({ type: 'warning', message })
	}
	for (const v of new Set(info.map((p) => p.appVersion))) {
		const w = versionWarning(v, supported)
		if (w) warn(w)
	}

	const crashLogs = info.map((p) => adb.followCrashes(p.serial, p.clockAtStart))
	const {
		ctx,
		steps,
		failures: carried,
	} = createContext(
		(step) => emit({ type: 'step', phone: phoneOf(step.phone), step }),
		(message) => emit({ type: 'log', message }),
		(phone, flow) =>
			emit({ type: 'step-start', phone: phoneOf(phone.label), flow }),
		warn,
	)

	const failures: string[] = []
	try {
		await scenario.run(ctx, phones, opts.scenarioOptions ?? {})
	} catch (err) {
		if (!(err instanceof StepFailed)) throw err
		failures.push(err.message)
	}
	if (carried.length)
		failures.unshift(new StepFailed({ failures: carried }).message)
	const finished = new Date()

	// Let the last lines arrive before stopping the readers.
	await sleep(1000)
	const crashes: PhoneCrash[] = []
	for (const [i, p] of info.entries()) {
		const log = await (crashLogs[i] as { stop(): Promise<string> }).stop()
		if (log.trim())
			await writeFile(path.join(outDir, `${p.label}-crash.txt`), log)
		const found = parseCrashes(log, opts.appId, p.clockAtStart)
		for (const crash of found) {
			crashes.push({ ...crash, phone: p.label })
			emit({ type: 'crash', phone: p, crash })
		}
	}

	const result: RunResult = {
		ok: failures.length === 0,
		scenario: scenario.id,
		title: scenario.title,
		appId: opts.appId,
		started: started.toISOString(),
		finished: finished.toISOString(),
		outDir,
		steps,
		phones: info,
		failures,
		crashes,
		warnings,
		tools,
	}
	await writeFile(
		path.join(outDir, 'run.json'),
		JSON.stringify(
			{ ...result, scenarioOptions: opts.scenarioOptions ?? {} },
			null,
			2,
		),
	)
	try {
		result.report = await writeReport(result)
	} catch (err) {
		// The run's result matters more than its report; run.json is written.
		const message = `No report written: ${err instanceof Error ? err.message : String(err)}`
		result.warnings.push(message)
		emit({ type: 'warning', message })
	}
	emit({ type: 'done', result })
	return result
}

/** Plain lines for the `run` command, CI and logs. */
function linePrinter(print: (line: string) => void) {
	return (e: RunEvent): void => {
		if (e.type === 'tools')
			for (const t of Object.values(e.tools))
				print(`${t.id} ${t.version} (${t.source}): ${t.path}`)
		else if (e.type === 'phones')
			for (const p of e.phones)
				print(
					`${phoneTitle(p)}: Android ${p.android}, ${e.appId} ${p.appVersion}, named "${p.name}"`,
				)
		else if (e.type === 'warning') print(`WARN ${e.message}`)
		else if (e.type === 'log') print(e.message)
		else if (e.type === 'step') {
			const s = e.step
			const secs = `${Math.round(s.durationMs / 1000)} s`
			if (s.ok) print(`ok   ${s.phone}  ${s.flow} (${secs})`)
			else if (s.knownBug)
				print(
					`KNOWN BUG ${s.phone}  ${s.flow} (${secs}): ${s.knownBug}\n     log: ${s.log}`,
				)
			else {
				print(
					`FAIL ${s.phone}  ${s.flow} (${secs}${s.timedOut ? ', timed out' : ''})`,
				)
				print(`     log: ${s.log}`)
				if (s.screenshot) print(`     screenshot: ${s.screenshot}`)
			}
		} else if (e.type === 'crash')
			print(
				`CRASH ${e.phone.label}  ${e.crash.process} at ${clockTime(e.crash.at)} (${e.crash.kind}): ${e.crash.summary}`,
			)
		else if (e.type === 'done') {
			const r = e.result
			const total = Math.round(
				(Date.parse(r.finished) - Date.parse(r.started)) / 1000,
			)
			print(
				`${r.ok ? 'PASS' : 'FAIL'} ${r.scenario} in ${Math.floor(total / 60)} min ${total % 60} s${r.steps.some((s) => s.knownBug) ? ' (with a known app bug)' : ''}`,
			)
			print(`artifacts: ${r.outDir}`)
			if (r.report) print(`report: ${r.report.html}\nzip: ${r.report.zip}`)
		}
	}
}
