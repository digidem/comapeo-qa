import { type ChildProcess, spawn } from 'node:child_process'
import { homedir } from 'node:os'
import path from 'node:path'

const isWindows = process.platform === 'win32'
const isMac = process.platform === 'darwin'

/** Key into the tool manifest, e.g. `darwin-arm64`, `win32-x64`. */
export function platformKey(
	platform: NodeJS.Platform = process.platform,
	arch: string = process.arch,
): string {
	return `${platform}-${arch}`
}

export function exe(name: string): string {
	return isWindows ? `${name}.exe` : name
}

/** Extra lines for "no phone seen": only Windows needs a USB driver. */
export const usbDriverHelp: string[] = isWindows
	? [
			'5. Windows needs a USB driver for some phones: Samsung "Android USB Driver", or the phone maker\'s own. Google Pixel and others use the Google USB Driver.',
		]
	: []

/** A path typed or dragged into the terminal, without the shell quoting it arrives with. */
export function droppedPath(raw: string): string {
	const s = raw.trim()
	const quoted = /^(['"])(.*)\1$/.exec(s)
	if (quoted) return quoted[2] ?? ''
	// Terminals on macOS and Linux escape spaces with a backslash; on Windows a backslash separates folders.
	return isWindows ? s : s.replace(/\\(.)/g, '$1')
}

/** Name of Maestro's own launcher script; only used to find an installed Maestro. */
export const maestroLauncher = isWindows ? 'maestro.bat' : 'maestro'

export function defaultCacheDir(env: NodeJS.ProcessEnv = process.env): string {
	if (env.COMAPEO_QA_CACHE) return path.resolve(env.COMAPEO_QA_CACHE)
	if (isMac) return path.join(homedir(), 'Library', 'Caches', 'comapeo-qa')
	if (isWindows)
		return path.join(
			env.LOCALAPPDATA ?? path.join(homedir(), 'AppData', 'Local'),
			'comapeo-qa',
			'Cache',
		)
	return path.join(
		env.XDG_CACHE_HOME ?? path.join(homedir(), '.cache'),
		'comapeo-qa',
	)
}

/** Where Temurin's archive keeps the runtime, relative to its top folder. */
export const javaHomeInArchive = isMac ? path.join('Contents', 'Home') : ''

/** Usual adb locations outside PATH: the Android SDK's platform-tools. */
export function adbCandidates(env: NodeJS.ProcessEnv = process.env): string[] {
	const sdks = [env.ANDROID_HOME, env.ANDROID_SDK_ROOT]
	if (isMac) sdks.push(path.join(homedir(), 'Library', 'Android', 'sdk'))
	else if (isWindows && env.LOCALAPPDATA)
		sdks.push(path.join(env.LOCALAPPDATA, 'Android', 'Sdk'))
	else sdks.push(path.join(homedir(), 'Android', 'Sdk'))
	return sdks
		.filter((s): s is string => !!s)
		.map((s) => path.join(s, 'platform-tools', exe('adb')))
}

/**
 * Lists installed Java homes of version 17 or later. On macOS `java` on PATH
 * is Apple's stub, which finds a JDK by itself, so ask `java_home` instead.
 */
export const javaHomeLister: { command: string; args: string[] } | undefined =
	isMac ? { command: '/usr/libexec/java_home', args: ['-v', '17+'] } : undefined

/**
 * Unpack with the OS's own tools. bsdtar (macOS, and Windows 10+ as
 * System32\tar.exe) reads zip; GNU tar doesn't, hence unzip on Linux.
 * Absolute paths because Git for Windows puts a GNU tar earlier on PATH.
 */
export function extractCommand(
	archive: string,
	dest: string,
	env: NodeJS.ProcessEnv = process.env,
): { command: string; args: string[] } {
	if (isWindows)
		return {
			command: path.join(
				env.SystemRoot ?? 'C:\\Windows',
				'System32',
				'tar.exe',
			),
			args: ['-xf', archive, '-C', dest],
		}
	if (!isMac && archive.endsWith('.zip'))
		return { command: 'unzip', args: ['-q', archive, '-d', dest] }
	return {
		command: isMac ? '/usr/bin/tar' : 'tar',
		args: ['-xf', archive, '-C', dest],
	}
}

function pathKey(env: NodeJS.ProcessEnv): string {
	return Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH'
}

/** Prepend folders to PATH, keeping the variable's own name (Path on Windows). */
export function withPath(
	env: NodeJS.ProcessEnv,
	dirs: string[],
): NodeJS.ProcessEnv {
	const key = pathKey(env)
	const rest = env[key] ? [env[key]] : []
	return { ...env, [key]: [...dirs, ...rest].join(path.delimiter) }
}

export function pathDirs(env: NodeJS.ProcessEnv = process.env): string[] {
	return (env[pathKey(env)] ?? '').split(path.delimiter).filter(Boolean)
}

const running = new Set<ChildProcess>()

/** Spawn with no shell, tracked so killAll() can stop it and its children. */
export function spawnTracked(
	command: string,
	args: string[],
	options: {
		stdio: 'pipe' | ['ignore', number, number]
		env?: NodeJS.ProcessEnv
	},
): ChildProcess {
	// A process group lets one kill reach the JVM and anything it starts.
	const child = spawn(command, args, {
		stdio: options.stdio,
		env: options.env ?? process.env,
		detached: !isWindows,
		windowsHide: true,
	})
	running.add(child)
	child.once('exit', () => running.delete(child))
	return child
}

export interface Captured {
	code: number | null
	stdout: string
	stderr: string
}

/** Run to completion and collect output; rejects only if it can't start. */
export function capture(
	command: string,
	args: string[],
	env?: NodeJS.ProcessEnv,
): Promise<Captured> {
	const child = spawnTracked(command, args, {
		stdio: 'pipe',
		...(env ? { env } : {}),
	})
	let stdout = ''
	let stderr = ''
	child.stdout?.setEncoding('utf8').on('data', (d: string) => (stdout += d))
	child.stderr?.setEncoding('utf8').on('data', (d: string) => (stderr += d))
	return new Promise((resolve, reject) => {
		child.once('error', reject)
		child.once('close', (code) => resolve({ code, stdout, stderr }))
	})
}

export function killTree(child: ChildProcess): void {
	if (child.pid === undefined || child.exitCode !== null) return
	try {
		if (isWindows) {
			spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
				stdio: 'ignore',
				windowsHide: true,
			})
		} else {
			process.kill(-child.pid, 'SIGTERM')
		}
	} catch {
		// already gone
	}
}

export function killAll(): void {
	for (const child of running) killTree(child)
}
