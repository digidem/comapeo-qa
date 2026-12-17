import { openSync, closeSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'

import type { Adb } from './adb.ts'
import { timestamp } from './names.ts'
import { wake } from './phones.ts'
import { killTree, spawnTracked } from './platform.ts'
import type { Launch } from './tools/resolve.ts'

const DEFAULT_STEP_TIMEOUT_MS = 8 * 60_000

// Maestro prints each step as "<description>... COMPLETED" (or FAILED, …).
const STEP_LINE = /\.\.\. (COMPLETED|FAILED|WARNED|SKIPPED)$/m

export type FlowEnv = Record<string, string>

export interface FlowResult {
	ok: boolean
	durationMs: number
	log: string
	/** Newest screenshot Maestro wrote during a failed flow. */
	screenshot?: string
	timedOut?: boolean
	/** The first attempt failed before any step ran, so the flow ran again. */
	retried?: boolean
}

export interface Phone {
	readonly serial: string
	readonly label: string
	readonly name: string
	run(flow: string, env?: FlowEnv): Promise<FlowResult>
	/** Stop the app; its data stays. The `home` flow starts it again. */
	stopApp(): Promise<void>
	/** Put a file in the phone's Downloads, where its file picker lists it. */
	addToDownloads(file: string, name: string): Promise<void>
}

export interface MaestroPhoneOptions {
	serial: string
	label: string
	name: string
	appId: string
	flowsDir: string
	outDir: string
	maestro: Launch
	adb: Adb
	/** Kill a flow that runs longer than this; Maestro can hang installing its driver. */
	stepTimeoutMs?: number
}

export class MaestroPhone implements Phone {
	readonly serial: string
	readonly label: string
	readonly name: string
	readonly #opts: MaestroPhoneOptions
	// A second Maestro session on a phone takes over the driver and fails the first.
	#queue: Promise<unknown> = Promise.resolve()

	constructor(opts: MaestroPhoneOptions) {
		this.serial = opts.serial
		this.label = opts.label
		this.name = opts.name
		this.#opts = opts
	}

	get debugDir(): string {
		return path.join(this.#opts.outDir, this.label)
	}

	run(flow: string, env: FlowEnv = {}): Promise<FlowResult> {
		return this.#enqueue(async () => {
			// The Moto's screen can sleep mid-run despite staying on over USB.
			await wake(this.#opts.adb, this.serial).catch(() => {})
			return this.#run(flow, env)
		})
	}

	stopApp(): Promise<void> {
		const { adb, appId } = this.#opts
		return this.#enqueue(async () => {
			await adb.shell(this.serial, ['am', 'force-stop', appId])
		})
	}

	addToDownloads(file: string, name: string): Promise<void> {
		const { adb } = this.#opts
		const target = `/sdcard/Download/${name}`
		return this.#enqueue(async () => {
			await adb.exec(['-s', this.serial, 'push', file, target])
			// Without a scan the picker's Recent files doesn't show it.
			await adb.shell(this.serial, [
				'am',
				'broadcast',
				'-a',
				'android.intent.action.MEDIA_SCANNER_SCAN_FILE',
				'-d',
				`file://${target}`,
			])
		})
	}

	#enqueue<T>(task: () => Promise<T>): Promise<T> {
		const next = this.#queue.then(task)
		this.#queue = next.catch(() => {})
		return next
	}

	async #run(flow: string, env: FlowEnv): Promise<FlowResult> {
		const first = await this.#attempt(flow, env, '')
		if (first.result.ok || first.stepsRan) return first.result
		const second = await this.#attempt(flow, env, '-retry')
		return { ...second.result, retried: true }
	}

	async #attempt(
		flow: string,
		env: FlowEnv,
		suffix: string,
	): Promise<{ result: FlowResult; stepsRan: boolean }> {
		const { appId, flowsDir, outDir, maestro, serial } = this.#opts
		const started = Date.now()
		const log = path.join(
			outDir,
			`${this.label}-${timestamp(new Date(started), false)}-${flow}${suffix}.log`,
		)
		const args = [
			...maestro.args,
			'--device',
			serial,
			'test',
			'-e',
			`APP_ID=${appId}`,
			...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
			'--debug-output',
			this.debugDir,
			path.join(flowsDir, `${flow}.yaml`),
		]
		const fd = openSync(log, 'w')
		let code: number | null
		let timedOut = false
		try {
			const child = spawnTracked(maestro.command, args, {
				stdio: ['ignore', fd, fd],
				env: maestro.env,
			})
			const timer = setTimeout(() => {
				timedOut = true
				killTree(child)
			}, this.#opts.stepTimeoutMs ?? DEFAULT_STEP_TIMEOUT_MS)
			code = await new Promise<number | null>((resolve, reject) => {
				child.once('error', reject)
				child.once('exit', (c) => resolve(c))
			}).finally(() => clearTimeout(timer))
		} finally {
			closeSync(fd)
		}
		const durationMs = Date.now() - started
		const stepsRan = STEP_LINE.test(await readFile(log, 'utf8'))
		if (code === 0 && !timedOut)
			return { result: { ok: true, durationMs, log }, stepsRan }
		const screenshot = await newestPng(this.debugDir, started)
		return {
			result: {
				ok: false,
				durationMs,
				log,
				...(screenshot ? { screenshot } : {}),
				...(timedOut ? { timedOut } : {}),
			},
			stepsRan,
		}
	}
}

async function newestPng(
	dir: string,
	since: number,
): Promise<string | undefined> {
	let best: { file: string; mtime: number } | undefined
	let entries: string[]
	try {
		entries = await readdir(dir, { recursive: true })
	} catch {
		return undefined
	}
	for (const entry of entries) {
		if (!entry.endsWith('.png')) continue
		const file = path.join(dir, entry)
		const { mtimeMs } = await stat(file)
		if (mtimeMs >= since && (!best || mtimeMs > best.mtime))
			best = { file, mtime: mtimeMs }
	}
	return best?.file
}
