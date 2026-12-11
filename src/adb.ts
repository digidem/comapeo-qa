import { CommandFailed } from './errors.ts'
import { spawnTracked } from './platform.ts'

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
	exec(args: string[]): Promise<string> {
		const child = spawnTracked(this.#bin, args, { stdio: 'pipe' })
		let out = ''
		let err = ''
		child.stdout?.setEncoding('utf8').on('data', (d: string) => (out += d))
		child.stderr?.setEncoding('utf8').on('data', (d: string) => (err += d))
		return new Promise((resolve, reject) => {
			child.once('error', reject)
			child.once('close', (code) => {
				if (code === 0) resolve(out)
				else
					reject(
						new CommandFailed({
							command: `adb ${args.join(' ')}`,
							exitCode: String(code),
							output: (err || out).trim(),
						}),
					)
			})
		})
	}

	shell(serial: string, command: string[]): Promise<string> {
		return this.exec(['-s', serial, 'shell', ...command])
	}

	async devices(): Promise<AdbDevice[]> {
		return parseDevices(await this.exec(['devices', '-l']))
	}
}
