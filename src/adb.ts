import { CommandFailed } from './errors.ts'
import { capture, killTree, spawnTracked } from './platform.ts'

export interface AdbDevice {
	serial: string
	state: string
	model?: string
	product?: string
	transport?: string
}

/** Parse `adb devices -l`. */
export function parseDevices(output: string): AdbDevice[] {
	const devices: AdbDevice[] = []
	for (const line of output.split(/\r?\n/)) {
		const trimmed = line.trim()
		if (
			!trimmed ||
			trimmed.startsWith('List of devices') ||
			trimmed.startsWith('*')
		)
			continue
		const [serial, state, ...rest] = trimmed.split(/\s+/)
		if (!serial || !state) continue
		const device: AdbDevice = { serial, state }
		for (const field of rest) {
			const i = field.indexOf(':')
			if (i < 0) continue
			const key = field.slice(0, i)
			const value = field.slice(i + 1)
			if (key === 'model') device.model = value
			else if (key === 'product') device.product = value
			else if (key === 'usb' || key === 'transport_id')
				device.transport ??= field
		}
		devices.push(device)
	}
	return devices
}

/** Parse versionName from `dumpsys package <id>`; undefined when not installed. */
export function parseVersionName(dumpsys: string): string | undefined {
	return /versionName=(\S+)/.exec(dumpsys)?.[1]
}

export class Adb {
	readonly #bin: string
	constructor(bin = 'adb') {
		this.#bin = bin
	}

	/** Run adb and return stdout. Every call that touches a phone names it with -s. */
	async exec(args: string[]): Promise<string> {
		const { code, stdout, stderr } = await capture(this.#bin, args)
		if (code !== 0)
			throw new CommandFailed({
				command: `adb ${args.join(' ')}`,
				exitCode: String(code),
				output: (stderr || stdout).trim(),
			})
		return stdout
	}

	shell(serial: string, command: string[]): Promise<string> {
		return this.exec(['-s', serial, 'shell', ...command])
	}

	async devices(): Promise<AdbDevice[]> {
		return parseDevices(await this.exec(['devices', '-l']))
	}

	/**
	 * Follow a phone's crash buffer until stop(). Maestro runs `logcat -c`
	 * before each flow, so reading the buffer afterwards misses crashes. On
	 * the Moto (Android 9) the reader also dies mid-run, so it restarts from
	 * the last time it saw, dropping lines it already has.
	 */
	followCrashes(serial: string, since: number): { stop(): Promise<string> } {
		const lines: string[] = []
		const seen = new Set<string>()
		let from = since
		let stopped = false
		let current: ReturnType<typeof spawnTracked> | undefined
		let partial = ''
		const start = (): Promise<void> => {
			const child = spawnTracked(
				this.#bin,
				[
					'-s',
					serial,
					'logcat',
					'-b',
					'crash',
					'-v',
					'epoch',
					'-T',
					from.toFixed(3),
				],
				{ stdio: 'pipe' },
			)
			current = child
			partial = ''
			child.on('error', () => {})
			child.stdout?.setEncoding('utf8').on('data', (d: string) => {
				const parts = (partial + d).split('\n')
				partial = parts.pop() ?? ''
				for (const line of parts) {
					if (seen.has(line)) continue
					seen.add(line)
					lines.push(line)
					const t = /^\s*(\d+\.\d+)\s/.exec(line)?.[1]
					if (t) from = Math.max(from, Number(t))
				}
			})
			return new Promise((resolve) => child.once('close', () => resolve()))
		}
		const loop = (async () => {
			while (!stopped) {
				await start()
				if (!stopped) await new Promise((r) => setTimeout(r, 1000))
			}
		})()
		return {
			async stop() {
				stopped = true
				if (current) killTree(current)
				await loop
				if (partial && !seen.has(partial)) lines.push(partial)
				return lines.join('\n')
			},
		}
	}
}
