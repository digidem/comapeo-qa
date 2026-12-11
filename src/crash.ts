export interface Crash {
	/** Phone clock, seconds since the epoch. */
	at: number
	kind: 'java' | 'native'
	/** e.g. com.comapeo or com.comapeo:ComapeoCore */
	process: string
	pid: number
	/** First line that says what went wrong. */
	summary: string
}

const LINE = /^\s*(\d+)\.(\d+)\s+(\d+)\s+\d+\s+([A-Z])\s+([^:]+?)\s*:\s?(.*)$/

/**
 * Crashes of `appId` (and its subprocesses) in `logcat -d -b crash -v epoch`
 * output, at or after `since`. Java crashes were checked with `am crash` on
 * Android 9 and 14; the native format is from a dropbox record and untested.
 */
export function parseCrashes(
	output: string,
	appId: string,
	since: number,
): Crash[] {
	const id = appId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
	const javaProcess = new RegExp(`^Process: (${id}(?::[\\w.]+)?), PID`)
	const nativeProcess = new RegExp(
		`^Fatal signal .*\\bpid \\d+ \\((${id}(?::[\\w.]+)?)\\)`,
	)
	const nativeTomb = new RegExp(`>>> (${id}(?::[\\w.]+)?) <<<`)
	const crashes: Crash[] = []
	const lines = output.split(/\r?\n/)
	for (let i = 0; i < lines.length; i++) {
		const m = LINE.exec(lines[i] as string)
		if (!m) continue
		const at = Number(`${m[1]}.${m[2]}`)
		if (at < since) continue
		const pid = Number(m[3])
		const tag = m[5] as string
		const text = m[6] as string
		const java = tag === 'AndroidRuntime' ? javaProcess.exec(text) : null
		if (java) {
			const next = LINE.exec(lines[i + 1] ?? '')
			crashes.push({
				at,
				kind: 'java',
				process: java[1] as string,
				pid,
				summary: next?.[6] ?? text,
			})
			continue
		}
		const native = nativeProcess.exec(text)
		if (native) {
			crashes.push({
				at,
				kind: 'native',
				process: native[1] as string,
				pid: Number(/\bpid (\d+)/.exec(text)?.[1] ?? pid),
				summary: text.replace(/ in tid .*$/, ''),
			})
			continue
		}
		const tomb = nativeTomb.exec(text)
		// The tombstone repeats a crash already seen on its "Fatal signal" line.
		if (tomb && !crashes.some((c) => c.kind === 'native' && at - c.at < 30))
			crashes.push({
				at,
				kind: 'native',
				process: tomb[1] as string,
				pid: Number(/\bpid: (\d+)/.exec(text)?.[1] ?? pid),
				summary: 'native crash',
			})
	}
	return crashes
}
