import { readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

import type { Crash } from './crash.ts'
import type { CrashReader, Device, DeviceInfo } from './device.ts'
import { CommandFailed, PhoneNotReady } from './errors.ts'
import { capture } from './platform.ts'

async function run(command: string, args: string[]): Promise<string> {
	const { code, stdout, stderr } = await capture(command, args)
	if (code !== 0)
		throw new CommandFailed({
			command: `${command} ${args.join(' ')}`,
			exitCode: String(code),
			output: (stderr || stdout).trim(),
		})
	return stdout
}

const simctl = (...args: string[]) => run('xcrun', ['simctl', ...args])

/** A booted iOS simulator, named by its UDID. macOS with Xcode only. */
export class Simulator implements Device {
	readonly #udid: string

	constructor(udid: string) {
		this.#udid = udid
	}

	async info(appId: string): Promise<DeviceInfo> {
		const { devices } = JSON.parse(
			await simctl('list', 'devices', 'booted', '-j'),
		) as { devices: Record<string, Array<{ udid: string; name: string }>> }
		const [runtime, sim] =
			Object.entries(devices)
				.flatMap(([r, list]) => list.map((s) => [r, s] as const))
				.find(([, s]) => s.udid === this.#udid.toUpperCase()) ?? []
		if (!runtime || !sim)
			throw new PhoneNotReady({
				serial: this.#udid,
				reason: 'no booted simulator has this UDID',
			})
		const app = await simctl(
			'get_app_container',
			this.#udid,
			appId,
			'app',
		).catch(() => undefined)
		const appVersion =
			app &&
			(await run('plutil', [
				'-extract',
				'CFBundleShortVersionString',
				'raw',
				path.join(app.trim(), 'Info.plist'),
			]))
		return {
			manufacturer: 'Apple',
			model: `${sim.name} simulator`,
			// com.apple.CoreSimulator.SimRuntime.iOS-26-5
			os: runtime.replace(/^.*\.iOS-/, 'iOS ').replaceAll('-', '.'),
			...(appVersion ? { appVersion: appVersion.trim() } : {}),
			ownerNames: [],
			clock: Date.now() / 1000,
		}
	}

	/**
	 * A simulator doesn't sleep, but has no location unless given one. A fixed
	 * position is reported only once and the app soon calls it stale, so creep
	 * along a 1 km line.
	 */
	async wake(): Promise<void> {
		await simctl(
			'location',
			this.#udid,
			'start',
			'--speed=1',
			'51.5007,-0.1246',
			'51.5097,-0.1246',
		)
	}

	async stopApp(appId: string): Promise<void> {
		await simctl('terminate', this.#udid, appId)
	}

	addToDownloads(): Promise<void> {
		throw new Error('androidOnly scenarios do not run on simulators')
	}

	/** Simulated apps crash like Mac ones, into the Mac's own crash reports. */
	followCrashes(appId: string, since: number): CrashReader {
		const dir = path.join(homedir(), 'Library/Logs/DiagnosticReports')
		return {
			stop: async () => {
				const crashes: Crash[] = []
				const logs: string[] = []
				for (const f of await readdir(dir).catch(() => [])) {
					if (!f.endsWith('.ips')) continue
					const text = await readFile(path.join(dir, f), 'utf8').catch(() => '')
					const crash = parseIps(text, appId, this.#udid)
					if (!crash || crash.at < since) continue
					crashes.push(crash)
					logs.push(text)
				}
				return { crashes, log: logs.join('\n') }
			},
		}
	}
}

/** An .ips crash report: a line of JSON, then a JSON document. */
export function parseIps(
	text: string,
	appId: string,
	udid: string,
): Crash | undefined {
	const split = text.indexOf('\n')
	if (split < 0 || !text.includes(udid.toUpperCase())) return undefined
	try {
		const head = JSON.parse(text.slice(0, split)) as { bundleID?: string }
		if (head.bundleID !== appId) return undefined
		const body = JSON.parse(text.slice(split)) as {
			pid: number
			captureTime: string
			exception?: { type?: string; signal?: string }
		}
		return {
			// "2026-12-17 01:02:03.4567 +0000"
			at: Date.parse(body.captureTime) / 1000,
			kind: 'native',
			process: appId,
			pid: body.pid,
			summary:
				[body.exception?.type, body.exception?.signal]
					.filter(Boolean)
					.join(' ') || 'native crash',
		}
	} catch {
		return undefined
	}
}
