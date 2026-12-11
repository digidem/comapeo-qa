import * as clack from '@clack/prompts'

import { DownloadFailed } from '../errors.ts'
import { capture } from '../platform.ts'
import { type ToolId, tools } from '../tools/manifest.ts'
import {
	type MissingTool,
	type PrepareOptions,
	prepareTools,
	type ResolvedTool,
	type ToolEvent,
	type Toolset,
	maestroLaunch,
} from '../tools/resolve.ts'

export interface CheckComputerOptions extends Omit<PrepareOptions, 'onEvent'> {
	/** Draw with clack; otherwise print plain lines (CI, logs). */
	interactive: boolean
	print?: (line: string) => void
}

const mb = (bytes: number) => `${(bytes / 1e6).toFixed(0)} MB`

function describe(t: ResolvedTool): string {
	const where =
		t.source === 'installed'
			? `already installed, ${t.path}`
			: t.source === 'cache'
				? `downloaded earlier, ${t.path}`
				: t.source === 'downloaded'
					? `downloaded to ${t.path}`
					: `set by ${t.id === 'adb' ? 'ADB' : 'MAESTRO'}, ${t.path}`
	return `${tools[t.id].name} ${t.version} (${where})`
}

function explainMissing(t: MissingTool, willDownload: boolean): string {
	const spec = tools[t.id]
	return `${spec.name}: ${t.reason}. It ${spec.purpose}.${
		willDownload ? '' : ' Run `comapeo-qa prepare` to download it.'
	}`
}

/**
 * Screen 1 of the wizard, and `prepare`/`doctor`: find or download adb, Java
 * and Maestro, then check that Maestro starts. Returns the tools when all
 * are ready.
 */
export async function checkComputer(
	opts: CheckComputerOptions,
): Promise<Toolset | undefined> {
	const print = opts.print ?? console.log
	const ui = opts.interactive ? clackUi() : lineUi(print)
	ui.start()
	let found: Awaited<ReturnType<typeof prepareTools>>
	try {
		found = await prepareTools({ ...opts, onEvent: ui.event })
	} catch (err) {
		if (!(err instanceof DownloadFailed)) throw err
		ui.error(err.message)
		ui.end(false)
		return undefined
	}
	const missing = Object.values(found).filter(
		(t): t is MissingTool => 'missing' in t,
	)
	if (missing.length) {
		for (const t of missing) ui.error(explainMissing(t, !!opts.download))
		ui.end(false)
		return undefined
	}
	const toolset = found as Toolset
	ui.spin('Starting Maestro to check it works…')
	const started = await maestroStarts(toolset)
	if (started !== true) {
		ui.error(`Maestro didn't start: ${started}`)
		ui.end(false)
		return undefined
	}
	ui.ok(`Maestro starts (${toolset.maestro.version})`)
	ui.end(true)
	return toolset
}

/** Run `maestro --version` the way runs start it; true, or what went wrong. */
async function maestroStarts(t: Toolset): Promise<true | string> {
	const launch = maestroLaunch(t)
	const r = await capture(
		launch.command,
		[...launch.args, '--version'],
		launch.env,
	).catch((err: Error) => ({ code: -1, stdout: '', stderr: err.message }))
	const out = r.stdout.trim()
	if (r.code === 0 && out.split('\n').pop() === t.maestro.version) return true
	return (
		(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ') ||
		`exit code ${r.code}`
	)
}

interface Ui {
	start(): void
	event(e: ToolEvent): void
	spin(message: string): void
	ok(message: string): void
	error(message: string): void
	end(ok: boolean): void
}

function clackUi(): Ui {
	let bar: ReturnType<typeof clack.progress> | undefined
	let barAt = 0
	let spin: ReturnType<typeof clack.spinner> | undefined
	const downloading = new Map<ToolId, number>()
	return {
		start: () => clack.intro('Check the computer'),
		event(e) {
			if (e.type === 'download') {
				downloading.set(e.id, e.archive.size)
				bar = clack.progress({ max: 100 })
				barAt = 0
				bar.start(
					`Downloading ${tools[e.id].name} (${mb(e.archive.size)}). It ${tools[e.id].purpose}.`,
				)
			} else if (e.type === 'progress' && bar) {
				const pct = Math.floor((e.received / e.total) * 100)
				if (pct > barAt) {
					bar.advance(pct - barAt)
					barAt = pct
				}
			} else if (e.type === 'found') {
				if (bar && downloading.has(e.tool.id)) {
					bar.stop(describe(e.tool))
					bar = undefined
				} else clack.log.success(describe(e.tool))
			}
		},
		spin(message) {
			spin = clack.spinner()
			spin.start(message)
		},
		ok(message) {
			if (spin) spin.stop(message)
			else clack.log.success(message)
			spin = undefined
		},
		error(message) {
			if (bar) bar.error(message)
			else if (spin) spin.error(message)
			else clack.log.error(message)
			bar = undefined
			spin = undefined
		},
		end: (ok) =>
			ok
				? clack.outro('The computer is ready.')
				: clack.outro('The computer is not ready yet.'),
	}
}

function lineUi(print: (line: string) => void): Ui {
	let lastTenth = -1
	return {
		start: () => {},
		event(e) {
			if (e.type === 'download') {
				lastTenth = -1
				print(
					`downloading ${tools[e.id].name} (${mb(e.archive.size)}) from ${e.archive.url}`,
				)
			} else if (e.type === 'progress') {
				const tenth = Math.floor((e.received / e.total) * 10)
				if (tenth > lastTenth && tenth < 10) {
					print(`  ${tenth * 10}%`)
					lastTenth = tenth
				}
			} else if (e.type === 'found') print(`ok   ${describe(e.tool)}`)
		},
		spin: () => {},
		ok: (message) => print(`ok   ${message}`),
		error: (message) => print(`FAIL ${message}`),
		end: (ok) => print(ok ? 'ready' : 'not ready'),
	}
}
