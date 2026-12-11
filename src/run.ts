import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { Adb, parseVersionName } from './adb.ts'
import {
	ClearDataNotAllowed,
	PhoneNotReady,
	StepFailed,
	UnknownScenario,
	WrongPhoneCount,
} from './errors.ts'
import { deviceName, roleLabel, timestamp } from './names.ts'
import { MaestroPhone } from './phone.ts'
import { createContext, type Scenario, type StepRecord } from './scenario.ts'
import { invite } from './scenarios/invite.ts'
import { maestroLaunch, requireTools, type Toolset } from './tools/resolve.ts'

export const scenarios: Record<string, Scenario<Record<string, unknown>>> = {
	invite,
}

/** App ids that may hold real user data. */
const PRODUCTION_APP_IDS = new Set(['com.comapeo'])

const defaultFlowsDir = fileURLToPath(new URL('../flows', import.meta.url))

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
	print?: (line: string) => void
}

export interface PhoneInfo {
	label: string
	name: string
	serial: string
	model: string
	android: string
	appVersion: string
}

export interface RunResult {
	ok: boolean
	outDir: string
	steps: StepRecord[]
	phones: PhoneInfo[]
	failures: string[]
}

export async function runScenario(opts: RunOptions): Promise<RunResult> {
	const print = opts.print ?? console.log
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

	const phones = opts.serials.map((serial, i) => {
		const label = roleLabel(i)
		return new MaestroPhone({
			serial,
			label,
			name: deviceName(label),
			appId: opts.appId,
			flowsDir: opts.flowsDir ?? defaultFlowsDir,
			outDir,
			maestro,
			adb,
		})
	})

	const info: PhoneInfo[] = []
	for (const phone of phones) {
		const prop = async (key: string) =>
			(await adb.shell(phone.serial, ['getprop', key])).trim()
		const appVersion = parseVersionName(
			await adb.shell(phone.serial, ['dumpsys', 'package', opts.appId]),
		)
		if (!appVersion)
			throw new PhoneNotReady({
				serial: phone.serial,
				reason: `${opts.appId} is not installed`,
			})
		await phone.wake()
		info.push({
			label: phone.label,
			name: phone.name,
			serial: phone.serial,
			model: await prop('ro.product.model'),
			android: await prop('ro.build.version.release'),
			appVersion,
		})
	}
	for (const t of Object.values(tools))
		print(`${t.id} ${t.version} (${t.source}): ${t.path}`)
	for (const p of info)
		print(
			`Phone ${p.label}: ${p.model}, Android ${p.android}, ${opts.appId} ${p.appVersion}, named "${p.name}"`,
		)

	const { ctx, steps } = createContext(
		(s) => {
			const secs = `${Math.round(s.durationMs / 1000)} s`
			if (s.ok) print(`ok   ${s.phone}  ${s.flow} (${secs})`)
			else {
				print(
					`FAIL ${s.phone}  ${s.flow} (${secs}${s.timedOut ? ', timed out' : ''})`,
				)
				print(`     log: ${s.log}`)
				if (s.screenshot) print(`     screenshot: ${s.screenshot}`)
			}
		},
		(message) => print(message),
	)

	let failures: string[] = []
	try {
		await scenario.run(ctx, phones, opts.scenarioOptions ?? {})
	} catch (err) {
		if (!(err instanceof StepFailed)) throw err
		failures = [err.message]
	}
	const ok = failures.length === 0
	const finished = new Date()
	await writeFile(
		path.join(outDir, 'run.json'),
		JSON.stringify(
			{
				scenario: scenario.id,
				appId: opts.appId,
				scenarioOptions: opts.scenarioOptions ?? {},
				started: started.toISOString(),
				finished: finished.toISOString(),
				ok,
				failures,
				phones: info,
				tools,
				steps,
			},
			null,
			2,
		),
	)
	const total = Math.round((finished.getTime() - started.getTime()) / 1000)
	print(
		`${ok ? 'PASS' : 'FAIL'} ${scenario.id} in ${Math.floor(total / 60)} min ${total % 60} s`,
	)
	print(`artifacts: ${outDir}`)
	return { ok, outDir, steps, phones: info, failures }
}
