import { Adb, parseVersionName } from './adb.ts'
import { type Crash, parseCrashes } from './crash.ts'
import { PhoneNotReady } from './errors.ts'
import { inspectPhone, wake } from './phones.ts'
import { Simulator } from './simulator.ts'

export interface DeviceInfo {
	manufacturer: string
	model: string
	/** e.g. "Android 14" */
	os: string
	appVersion?: string
	/** Names the owner gave the phone; scrubbed from reports, like `ip`. */
	ownerNames: string[]
	ip?: string
	/** The phone's clock, seconds since the epoch. */
	clock: number
}

export interface CrashReader {
	/** Stop reading; `log` is empty when the phone logged nothing. */
	stop(): Promise<{ crashes: Crash[]; log: string }>
}

/** What a scenario needs from a phone besides Maestro. */
export interface Device {
	info(appId: string): Promise<DeviceInfo>
	/** Runs before every flow. */
	wake(): Promise<void>
	stopApp(appId: string): Promise<void>
	addToDownloads(file: string, name: string): Promise<void>
	followCrashes(appId: string, since: number): CrashReader
}

/** The devices with these serials (Android) or UDIDs (iOS simulators); throws if one isn't ready. */
export async function findDevices(
	adb: Adb,
	serials: string[],
): Promise<Device[]> {
	const isSimulator = (s: string) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-/i.test(s)
	const attached = serials.every(isSimulator) ? [] : await adb.devices()
	return serials.map((serial) => {
		if (isSimulator(serial)) return new Simulator(serial)
		const state = attached.find((d) => d.serial === serial)?.state
		if (state !== 'device')
			throw new PhoneNotReady({
				serial,
				reason: state ? `adb state is ${state}` : 'not connected',
			})
		return new AndroidPhone(adb, serial)
	})
}

export class AndroidPhone implements Device {
	readonly #adb: Adb
	readonly #serial: string

	constructor(adb: Adb, serial: string) {
		this.#adb = adb
		this.#serial = serial
	}

	async info(appId: string): Promise<DeviceInfo> {
		const appVersion = parseVersionName(
			await this.#adb.shell(this.#serial, ['dumpsys', 'package', appId]),
		)
		const facts = await inspectPhone(this.#adb, this.#serial)
		const clock = await this.#adb.shell(this.#serial, ['date', '+%s'])
		return {
			manufacturer: facts.manufacturer,
			model: facts.model,
			os: `Android ${facts.android}`,
			...(appVersion ? { appVersion } : {}),
			ownerNames: facts.ownerNames,
			...(facts.wifi ? { ip: facts.wifi.ip } : {}),
			clock: Number(clock.trim()),
		}
	}

	wake(): Promise<void> {
		return wake(this.#adb, this.#serial)
	}

	async stopApp(appId: string): Promise<void> {
		await this.#adb.shell(this.#serial, ['am', 'force-stop', appId])
	}

	async addToDownloads(file: string, name: string): Promise<void> {
		const target = `/sdcard/Download/${name}`
		await this.#adb.exec(['-s', this.#serial, 'push', file, target])
		// Without a scan the picker's Recent files doesn't show it.
		await this.#adb.shell(this.#serial, [
			'am',
			'broadcast',
			'-a',
			'android.intent.action.MEDIA_SCANNER_SCAN_FILE',
			'-d',
			`file://${target}`,
		])
	}

	followCrashes(appId: string, since: number): CrashReader {
		const follower = this.#adb.followCrashes(this.#serial, since)
		return {
			async stop() {
				const log = await follower.stop()
				return { log, crashes: parseCrashes(log, appId, since) }
			},
		}
	}
}
