import type { Adb } from './adb.ts'

export interface PhoneFacts {
	serial: string
	manufacturer: string
	model: string
	android: string
	/** System language, e.g. en-GB. */
	locale: string
	battery?: number
	stayOn: boolean
	/** Still locked after waking: a PIN, pattern or password is set. */
	locked: boolean
	wifi?: { ip: string; prefix: number; subnet: string }
	/** Names the owner gave the phone; scrubbed from reports. */
	ownerNames: string[]
}

/** Keep the phone awake on USB, wake it and dismiss a lock screen without a PIN. */
export async function wake(adb: Adb, serial: string): Promise<void> {
	// One call, not three: it runs before every step, some of them timed.
	await adb.shell(serial, [
		'svc power stayon usb; input keyevent KEYCODE_WAKEUP; wm dismiss-keyguard',
	])
}

const SEP = '@@comapeo-qa@@'

/** Wake the phone, then read what screen 3 checks, in one adb shell. */
export async function inspectPhone(
	adb: Adb,
	serial: string,
): Promise<PhoneFacts> {
	await wake(adb, serial)
	const commands = [
		'getprop ro.product.manufacturer',
		'getprop ro.product.model',
		'getprop ro.build.version.release',
		'getprop persist.sys.locale',
		'getprop ro.product.locale',
		'dumpsys battery',
		'settings get global stay_on_while_plugged_in',
		'dumpsys trust',
		'ip -4 addr show wlan0',
		'settings get global device_name',
		'settings get secure bluetooth_name',
	]
	const out = await adb.shell(serial, [
		commands.join(`; echo ${SEP}; `) + '; true',
	])
	const p = out.split(SEP).map((s) => s.trim())
	return parseFacts(serial, p)
}

export function parseFacts(serial: string, p: string[]): PhoneFacts {
	const v = (i: number) => {
		const s = p[i] ?? ''
		return s === 'null' ? '' : s
	}
	const battery = /^\s*level: (\d+)/m.exec(v(5))?.[1]
	const inet = /inet (\d+\.\d+\.\d+\.\d+)\/(\d+)/.exec(v(8))
	// A name still set to the model says nothing about the owner.
	const ownerNames = [...new Set([v(9), v(10)])].filter(
		(n) => n && n.toLowerCase() !== v(1).toLowerCase(),
	)
	return {
		serial,
		manufacturer: v(0),
		model: v(1),
		android: v(2),
		locale: v(3) || v(4),
		...(battery ? { battery: Number(battery) } : {}),
		// 0 is off; any of the plugged-in bits (AC 1, USB 2, wireless 4) is on.
		stayOn: (Number(v(6)) & 2) !== 0,
		locked: /deviceLocked=1/.test(v(7)),
		...(inet
			? {
					wifi: {
						ip: inet[1] as string,
						prefix: Number(inet[2]),
						subnet: subnetOf(inet[1] as string, Number(inet[2])),
					},
				}
			: {}),
		ownerNames,
	}
}

export function subnetOf(ip: string, prefix: number): string {
	const n = ip.split('.').reduce((a, o) => (a << 8) | Number(o), 0) >>> 0
	const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0
	const net = (n & mask) >>> 0
	return `${[24, 16, 8, 0].map((s) => (net >>> s) & 255).join('.')}/${prefix}`
}

export interface PhoneProblem {
	serial: string
	/** Blocks the run, or only worth knowing. */
	blocking: boolean
	message: string
}

const LOW_BATTERY = 30

/** What would stop a scenario, in plain words. Network details stay out of messages. */
export function phoneProblems(phones: PhoneFacts[]): PhoneProblem[] {
	const problems: PhoneProblem[] = []
	for (const f of phones) {
		const add = (blocking: boolean, message: string) =>
			problems.push({ serial: f.serial, blocking, message })
		if (f.locked)
			add(
				true,
				'is locked with a PIN, pattern or password. Unlock it; better still, set the screen lock to None or Swipe for testing.',
			)
		if (!/^en\b/i.test(f.locale))
			add(
				true,
				`has its language set to ${f.locale || 'unknown'}. The tests read English text: set the system language to English.`,
			)
		if (!f.wifi) add(true, 'is not connected to Wi-Fi.')
		if (f.battery !== undefined && f.battery < LOW_BATTERY)
			add(false, `has ${f.battery}% battery. Charge it if the run stops.`)
	}
	const subnets = new Set(
		phones.flatMap((f) => (f.wifi ? [f.wifi.subnet] : [])),
	)
	if (subnets.size > 1)
		for (const f of phones)
			if (f.wifi)
				problems.push({
					serial: f.serial,
					blocking: true,
					message:
						'is on a different network from the other phones. Connect them all to the same Wi-Fi.',
				})
	return problems
}
