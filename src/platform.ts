import { type ChildProcess, spawn } from 'node:child_process'

const isWindows = process.platform === 'win32'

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
	// Maestro is a shell script that starts a JVM; a process group lets one
	// kill reach both.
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
