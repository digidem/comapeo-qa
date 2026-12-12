import { stat } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'

import * as clack from '@clack/prompts'

import { Adb, type AdbDevice, parseVersionName } from '../adb.ts'
import { readApk } from '../apk.ts'
import {
	cachedApks,
	downloadApk,
	installApk,
	listReleases,
	type Release,
} from '../builds.ts'
import { DownloadFailed, InstallFailed } from '../errors.ts'
import { describeFlow } from '../flow-names.ts'
import { inspectPhone, type PhoneFacts, phoneProblems } from '../phones.ts'
import { killAll, usbDriverHelp } from '../platform.ts'
import {
	clockTime,
	defaultFlowsDir,
	PRODUCTION_APP_IDS,
	type RunEvent,
	type RunResult,
	runScenario,
	scenarios,
	supportedVersions,
	versionWarning,
} from '../run.ts'
import type { Toolset } from '../tools/resolve.ts'
import { checkComputer } from './check-computer.ts'

export interface WizardOptions {
	outRoot: string
	ignoreInstalled?: boolean
}

/** Typical durations, shown when choosing a scenario. */
const DURATION: Record<string, string> = {
	invite: 'about 3 minutes',
	'three-phone-sync': 'about 15 minutes',
	'three-phone-map': 'about 13 minutes',
	'three-phone': 'about 25 minutes',
}

function stop(message = 'Stopped. Nothing else was changed.'): never {
	killAll()
	clack.cancel(message)
	process.exit(130)
}

/** Unwrap a prompt's answer; Ctrl-C or Escape stops the wizard. */
function answer<T>(value: T): Exclude<T, symbol> {
	if (clack.isCancel(value)) stop()
	return value as Exclude<T, symbol>
}

const spinner = () => clack.spinner({ onCancel: () => stop() })

export async function wizard(opts: WizardOptions): Promise<boolean> {
	const tools = await checkComputer({
		download: true,
		interactive: true,
		ignoreInstalled: opts.ignoreInstalled ?? false,
	})
	if (!tools) return false
	const adb = new Adb(tools.adb.path)
	clack.intro('Connect phones')
	const serials = await connectPhones(adb)
	const facts = await checkPhones(adb, serials)
	const build = await chooseBuild(adb, facts)
	const chosen = await chooseScenario(facts)
	const result = await runChosen(tools, chosen, build.appId, opts.outRoot)
	report(result)
	return result.ok
}

// Screen 2

const MIN_PHONES = Math.min(
	...Object.values(scenarios).map((s) => s.phones.min),
)

function deviceLine(d: AdbDevice): string {
	const model = d.model?.replaceAll('_', ' ') ?? 'phone'
	if (d.state === 'device') return `${model}: ready`
	if (d.state === 'unauthorized')
		return 'a phone that hasn\'t allowed this computer yet: unlock it and tap Allow in "Allow USB debugging?" (tick "Always allow from this computer")'
	if (d.state === 'offline')
		return `${model}: offline. Unplug it and plug it in again.`
	if (d.state === 'no permissions')
		return 'a phone this computer has no permission to use (Linux udev rules)'
	return `${model}: ${d.state}`
}

const NOTHING_SEEN = [
	'No phones yet. For each phone:',
	'1. Plug it in with a cable that carries data (some only charge).',
	'2. Turn on developer options: Settings > About phone, tap "Build number" seven times.',
	'   Samsung: Settings > About phone > Software information > Build number.',
	'3. Turn on USB debugging: Settings > System > Developer options > USB debugging.',
	'   Samsung: Settings > Developer options > USB debugging.',
	'4. Unlock the phone and tap Allow when it asks about USB debugging.',
	...usbDriverHelp,
].join('\n')

async function connectPhones(adb: Adb): Promise<string[]> {
	for (;;) {
		const devices = await adb.devices()
		const ready = devices.filter((d) => d.state === 'device')
		clack.note(
			devices.length
				? devices.map((d, i) => `${i + 1}. ${deviceLine(d)}`).join('\n')
				: NOTHING_SEEN,
			devices.length ? 'Phones connected' : 'Connect phones',
		)
		const changed = new AbortController()
		const seen = JSON.stringify(devices)
		const watch = (async () => {
			while (!changed.signal.aborted) {
				await sleep(1000)
				const now = await adb.devices().catch(() => devices)
				if (JSON.stringify(now) !== seen) changed.abort()
			}
		})()
		const enough = ready.length >= MIN_PHONES
		const choice = await clack.select({
			message: enough
				? `${ready.length} phones ready. Plug in more, or carry on.`
				: `Waiting for at least ${MIN_PHONES} ready phones (this updates by itself).`,
			options: [
				...(enough
					? [{ value: 'go', label: 'Carry on with these phones' }]
					: []),
				{ value: 'refresh', label: 'Look again' },
			],
			signal: changed.signal,
		})
		const redraw = changed.signal.aborted
		changed.abort()
		await watch
		if (redraw) continue
		if (answer(choice) !== 'go') continue
		if (ready.length === MIN_PHONES) return ready.map((d) => d.serial)
		return pickPhones(ready)
	}
}

/** Only the chosen phones are checked, installed on and run; emulators start unticked. */
async function pickPhones(ready: AdbDevice[]): Promise<string[]> {
	for (;;) {
		const picked = answer(
			await clack.multiselect({
				message:
					'Which phones should the tests use? (Space to tick, Enter to carry on)',
				options: ready.map((d) => ({
					value: d.serial,
					label: d.model?.replaceAll('_', ' ') ?? d.serial,
					...(d.serial.startsWith('emulator-') ? { hint: 'emulator' } : {}),
				})),
				initialValues: ready
					.filter((d) => !d.serial.startsWith('emulator-'))
					.map((d) => d.serial),
				required: true,
			}),
		)
		if (picked.length >= MIN_PHONES) return picked
		clack.log.warn(`Pick at least ${MIN_PHONES}.`)
	}
}

// Screen 3

const phoneName = (f: PhoneFacts) =>
	f.model.toLowerCase().startsWith(f.manufacturer.toLowerCase())
		? f.model
		: `${f.manufacturer[0]?.toUpperCase()}${f.manufacturer.slice(1)} ${f.model}`

async function checkPhones(adb: Adb, serials: string[]): Promise<PhoneFacts[]> {
	clack.log.step('Check the phones')
	for (;;) {
		const s = spinner()
		s.start('Waking and checking each phone…')
		const facts = await Promise.all(serials.map((x) => inspectPhone(adb, x)))
		s.stop('Checked')
		for (const f of facts)
			clack.log.info(
				`${phoneName(f)}: Android ${f.android}, ${f.locale}, ${f.battery ?? '?'}% battery, ${f.wifi ? 'on Wi-Fi' : 'no Wi-Fi'}`,
			)
		const problems = phoneProblems(facts)
		const name = (serial: string) =>
			phoneName(facts.find((f) => f.serial === serial) as PhoneFacts)
		for (const p of problems)
			(p.blocking ? clack.log.error : clack.log.warn)(
				`${name(p.serial)} ${p.message}`,
			)
		if (!problems.some((p) => p.blocking)) {
			clack.log.success('All phones are ready.')
			return facts
		}
		answer(
			await clack.select({
				message: 'Fix the above on the phones, then check again.',
				options: [{ value: 'again', label: 'Check again' }],
			}),
		)
	}
}

// Screen 4

interface Build {
	file: string
	appId: string
	versionName: string
	versionCode: number
}

async function chooseBuild(adb: Adb, phones: PhoneFacts[]): Promise<Build> {
	clack.log.step('Choose the build')
	const s = spinner()
	s.start('Looking for CoMapeo releases…')
	let releases: Release[] = []
	try {
		releases = (await listReleases()).slice(0, 4)
		s.stop(`Found ${releases.length} recent releases`)
	} catch {
		s.stop('No connection to GitHub: showing builds downloaded earlier')
	}
	const cached = await cachedApks()
	const options = [
		...releases.map((r) => ({
			value: `release:${r.tag}`,
			label: `CoMapeo ${r.tag}`,
			hint: `released ${r.publishedAt.slice(0, 10)}${
				cached.some((c) => c.file.endsWith(r.apk.name)) ? ', downloaded' : ''
			}`,
		})),
		...cached
			.filter((c) => !releases.some((r) => c.file.endsWith(r.apk.name)))
			.map((c) => ({
				value: `file:${c.file}`,
				label: `${c.appId} ${c.versionName}`,
				hint: 'downloaded earlier',
			})),
		{ value: 'path', label: 'An APK file on this computer' },
		{ value: 'link', label: 'A download link (for example from EAS)' },
	]
	const pick = answer(
		await clack.select({
			message: 'Which build should the phones run?',
			options,
		}),
	)
	const file = await buildFile(pick, releases)
	const info = await readApk(file)
	clack.log.info(`${info.appId} ${info.versionName}`)
	const warning = versionWarning(
		info.versionName,
		await supportedVersions(defaultFlowsDir),
	)
	if (warning) clack.log.warn(warning)

	if (PRODUCTION_APP_IDS.has(info.appId))
		await confirmClear(adb, phones, info.appId)
	await installEverywhere(adb, phones, { file, ...info })
	return { file, ...info }
}

async function buildFile(pick: string, releases: Release[]): Promise<string> {
	if (pick.startsWith('file:')) return pick.slice(5)
	if (pick.startsWith('release:')) {
		const r = releases.find((x) => `release:${x.tag}` === pick) as Release
		return download(r.apk)
	}
	if (pick === 'link') {
		const url = answer(
			await clack.text({
				message: 'Paste the link to the APK',
				validate: (v) =>
					/^https:\/\//.test(v ?? '') ? undefined : 'Expected an https:// link',
			}),
		)
		return download({ url })
	}
	for (;;) {
		const raw = answer(
			await clack.text({
				message: 'Path to the APK (you can drag the file into this window)',
			}),
		)
		// Dragged files arrive quoted or with backslash-escaped spaces.
		const file = raw
			.trim()
			.replace(/^['"]|['"]$/g, '')
			.replace(/\\(.)/g, '$1')
		if (await stat(file).catch(() => undefined)) return file
		clack.log.error(`There's no file at ${file}`)
	}
}

async function download(
	source: Parameters<typeof downloadApk>[0],
): Promise<string> {
	const bar = clack.progress({ max: 100 })
	let at = 0
	bar.start(`Downloading ${source.name ?? 'the APK'}`)
	try {
		const file = await downloadApk(source, {
			onProgress: ({ received, total }) => {
				const pct = total ? Math.floor((received / total) * 100) : 0
				if (pct > at) {
					bar.advance(pct - at)
					at = pct
				}
			},
		})
		bar.stop('Downloaded')
		return file
	} catch (err) {
		bar.error(err instanceof DownloadFailed ? err.message : String(err))
		stop('Stopped: the build could not be downloaded.')
	}
}

async function confirmClear(adb: Adb, phones: PhoneFacts[], appId: string) {
	for (const f of phones) {
		const installed = parseVersionName(
			await adb.shell(f.serial, ['dumpsys', 'package', appId]),
		)
		if (!installed) continue
		clack.log.warn(
			`${phoneName(f)} has CoMapeo (${appId}) installed. The tests start by clearing its data: any projects, observations and settings on this phone will be deleted.`,
		)
		answer(
			await clack.text({
				message: `To go ahead, type the phone's model: ${f.model}`,
				validate: (v) =>
					v?.trim().toLowerCase() === f.model.toLowerCase()
						? undefined
						: `Type ${f.model}, or press Escape to stop`,
			}),
		)
	}
}

async function installEverywhere(
	adb: Adb,
	phones: PhoneFacts[],
	build: Build,
): Promise<void> {
	const s = spinner()
	s.start(
		`Installing ${build.appId} ${build.versionName} on ${phones.length} phones…`,
	)
	const results = await Promise.all(
		phones.map(async (f) => {
			const before = await adb.shell(f.serial, [
				'dumpsys',
				'package',
				build.appId,
			])
			if (
				parseVersionName(before) === build.versionName &&
				new RegExp(`versionCode=${build.versionCode}\\b`).test(before)
			)
				return `${phoneName(f)}: already has it`
			try {
				await installApk(adb, f.serial, build.file)
			} catch (err) {
				if (err instanceof InstallFailed) return err
				throw err
			}
			const after = parseVersionName(
				await adb.shell(f.serial, ['dumpsys', 'package', build.appId]),
			)
			return after === build.versionName
				? `${phoneName(f)}: installed`
				: new InstallFailed({
						reason: `${phoneName(f)} reports ${after ?? 'nothing'} after installing`,
					})
		}),
	)
	const failed = results.filter((r) => r instanceof InstallFailed)
	if (!failed.length) {
		s.stop(results.join('; '))
		return
	}
	s.error('Installing failed')
	for (const [i, r] of results.entries())
		if (r instanceof InstallFailed)
			clack.log.error(`${phoneName(phones[i] as PhoneFacts)}: ${r.message}`)
	stop('Stopped: fix the install, then start again.')
}

// Screen 5

interface Chosen {
	scenario: string
	serials: string[]
	names: Map<string, string>
}

async function chooseScenario(phones: PhoneFacts[]): Promise<Chosen> {
	clack.log.step('Choose a scenario')
	const fits = Object.values(scenarios).filter(
		(s) => s.phones.min <= phones.length,
	)
	const id = answer(
		await clack.select({
			message: 'Which scenario?',
			options: fits.map((s) => ({
				value: s.id,
				label: s.title,
				hint: `${s.phones.min === s.phones.max ? s.phones.min : `${s.phones.min}+`} phones, ${DURATION[s.id] ?? 'a few minutes'}`,
			})),
		}),
	)
	const scenario = scenarios[id] as (typeof fits)[number]
	if (scenario.note) clack.log.warn(scenario.note)
	const count = Math.min(scenario.phones.max, phones.length)
	const left = [...phones]
	const serials: string[] = []
	for (let i = 0; i < count; i++) {
		const label = String.fromCharCode(65 + i)
		if (left.length === 1) {
			serials.push((left.shift() as PhoneFacts).serial)
			continue
		}
		const serial = answer(
			await clack.select({
				message: `Which phone is Phone ${label}?`,
				options: left.map((f) => ({ value: f.serial, label: phoneName(f) })),
			}),
		)
		serials.push(serial)
		left.splice(
			left.findIndex((f) => f.serial === serial),
			1,
		)
	}
	const names = new Map(phones.map((f) => [f.serial, phoneName(f)]))
	clack.log.info(
		serials
			.map((s, i) => `Phone ${String.fromCharCode(65 + i)}: ${names.get(s)}`)
			.join('\n'),
	)
	return { scenario: id, serials, names }
}

// Screen 6

async function runChosen(
	tools: Toolset,
	chosen: Chosen,
	appId: string,
	outRoot: string,
): Promise<RunResult> {
	clack.log.step('Run')
	const s = spinner()
	const running = new Map<string, string>()
	let spinning = false
	const title = (label: string) =>
		`Phone ${label} (${chosen.names.get(chosen.serials[label.charCodeAt(0) - 65] as string)})`
	const refresh = () => {
		const msg = [...running.entries()]
			.map(([label, flow]) => `${title(label)}: ${describeFlow(flow)}`)
			.join('; ')
		if (!msg) return
		if (spinning) s.message(`${msg}…`)
		else {
			s.start(`${msg}…`)
			spinning = true
		}
	}
	const onEvent = (e: RunEvent) => {
		if (e.type === 'step-start') {
			running.set(e.phone.label, e.flow)
			refresh()
		} else if (e.type === 'step') {
			running.delete(e.phone.label)
			const st = e.step
			const line = `${title(e.phone.label)}: ${describeFlow(st.flow)}… ${
				st.ok
					? 'done'
					: st.knownBug
						? 'hit a known app bug'
						: st.timedOut
							? 'stopped responding'
							: 'FAILED'
			} in ${Math.round(st.durationMs / 1000)} s`
			if (spinning) {
				if (st.ok || st.knownBug) s.stop(line)
				else s.error(line)
				spinning = false
			} else if (st.ok) clack.log.success(line)
			else (st.knownBug ? clack.log.warn : clack.log.error)(line)
			refresh()
		} else if (e.type === 'warning') clack.log.warn(e.message)
		else if (e.type === 'log') clack.log.info(e.message)
	}
	return runScenario({
		scenario: chosen.scenario,
		serials: chosen.serials,
		appId,
		allowClearData: true,
		outRoot,
		tools,
		onEvent,
	})
}

// Screen 7

function report(r: RunResult): void {
	for (const s of r.steps)
		if (s.knownBug)
			clack.log.warn(
				`Phone ${s.phone} hit an app bug we already know about, so it doesn't count as a failure: ${s.knownBug}`,
			)
	const failed = r.steps.filter((s) => !s.ok && !s.knownBug)
	if (r.ok) clack.log.success('Passed.')
	else {
		for (const f of failed) {
			clack.log.error(
				`Phone ${f.phone}: ${describeFlow(f.flow)} failed.${f.screenshot ? `\nScreenshot: ${f.screenshot}` : ''}`,
			)
		}
		const hints: string[] = []
		for (const c of r.crashes)
			hints.push(
				`CoMapeo crashed on Phone ${c.phone} at ${clockTime(c.at)} (${c.kind === 'native' ? 'native crash' : c.summary}). Failures on other phones may only be a result of that.`,
			)
		if (!r.crashes.length) {
			if (failed.some((f) => f.timedOut))
				hints.push(
					'Maestro stopped responding on a phone. Unplug it, plug it in again and rerun.',
				)
			hints.push(
				'If a screenshot shows the lock screen or another app, unlock the phone and close other apps. If phones never saw each other, check they are on the same Wi-Fi.',
			)
		}
		clack.note(hints.join('\n'), 'Likely cause')
	}
	if (r.report)
		clack.note(
			[
				`Report: ${r.report.html}`,
				`Zip to attach to an issue: ${r.report.zip}`,
				'',
				'Serials, network addresses and phone names are replaced with labels.',
				'Screenshots are included as taken: look at them before posting the zip publicly.',
			].join('\n'),
			'Report',
		)
	clack.outro(r.ok ? 'Done.' : 'Done, with a failure.')
}
