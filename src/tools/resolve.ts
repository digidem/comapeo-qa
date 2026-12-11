import { readdir, realpath, stat } from 'node:fs/promises'
import path from 'node:path'

import { ToolsMissing } from '../errors.ts'
import {
	adbCandidates,
	capture,
	defaultCacheDir,
	exe,
	javaHomeInArchive,
	javaHomeLister,
	maestroLauncher,
	pathDirs,
	platformKey,
	withPath,
} from '../platform.ts'
import { type FetchLike, install, type Progress } from './download.ts'
import { type Archive, type ToolId, tools } from './manifest.ts'

export type ToolSource = 'override' | 'installed' | 'cache' | 'downloaded'

export interface ResolvedTool {
	id: ToolId
	version: string
	source: ToolSource
	/** adb: the executable. java and maestro: their home folder. */
	path: string
}

export interface MissingTool {
	id: ToolId
	missing: true
	/** Plain-words reason, e.g. "not found" or "version 11 is too old". */
	reason: string
}

export type ToolStatus = ResolvedTool | MissingTool

export type Toolset = Record<ToolId, ResolvedTool>

export type ToolEvent =
	| { type: 'found'; tool: ResolvedTool }
	| { type: 'missing'; tool: MissingTool }
	| { type: 'download'; id: ToolId; archive: Archive }
	| ({ type: 'progress'; id: ToolId } & Progress)

export interface ToolOptions {
	env?: NodeJS.ProcessEnv
	cacheDir?: string
	/** Use only the tool's own cache (and ADB/MAESTRO overrides). */
	ignoreInstalled?: boolean
	platform?: string
}

export interface PrepareOptions extends ToolOptions {
	download?: boolean
	fetch?: FetchLike
	onEvent?: (event: ToolEvent) => void
}

const ORDER: ToolId[] = ['adb', 'java', 'maestro']

/** Find each tool, downloading what's missing when `download` is set. */
export async function prepareTools(
	opts: PrepareOptions = {},
): Promise<Record<ToolId, ToolStatus>> {
	const result = {} as Record<ToolId, ToolStatus>
	for (const id of ORDER) {
		let status = await findTool(id, opts)
		if ('missing' in status && opts.download && !overrideFor(id, opts.env)) {
			const archive = tools[id].archives[opts.platform ?? platformKey()]
			if (archive) {
				opts.onEvent?.({ type: 'download', id, archive })
				await install(archive, cachePath(id, opts), {
					...(opts.fetch ? { fetch: opts.fetch } : {}),
					onProgress: (p) => opts.onEvent?.({ type: 'progress', id, ...p }),
				})
				const fresh = await fromCache(id, opts)
				status = fresh
					? { ...fresh, source: 'downloaded' }
					: {
							id,
							missing: true,
							reason: 'the download did not unpack as expected',
						}
			} else {
				status = {
					id,
					missing: true,
					reason: `no download for ${opts.platform ?? platformKey()}`,
				}
			}
		}
		result[id] = status
		opts.onEvent?.(
			'missing' in status
				? { type: 'missing', tool: status }
				: { type: 'found', tool: status },
		)
	}
	return result
}

/** All three tools without downloading; throws ToolsMissing naming what's absent. */
export async function requireTools(opts: ToolOptions = {}): Promise<Toolset> {
	const found = await prepareTools({ ...opts, download: false })
	const missing = Object.values(found).filter(
		(t): t is MissingTool => 'missing' in t,
	)
	if (missing.length)
		throw new ToolsMissing({
			tools: missing.map((t) => `${tools[t.id].name}: ${t.reason}`).join('; '),
		})
	return found as Toolset
}

export interface Launch {
	command: string
	args: string[]
	env: NodeJS.ProcessEnv
}

/**
 * Start Maestro's JVM directly, as its launchers do. Windows won't spawn
 * maestro.bat without cmd, whose quoting can't carry every `-e` value.
 */
export function maestroLaunch(
	t: Toolset,
	baseEnv: NodeJS.ProcessEnv = process.env,
): Launch {
	const javaBin = path.join(t.java.path, 'bin')
	const env = withPath(
		{
			...baseEnv,
			JAVA_HOME: t.java.path,
			MAESTRO_CLI_NO_ANALYTICS: '1',
			MAESTRO_DISABLE_UPDATE_CHECK: 'true',
			MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED: 'true',
		},
		[path.dirname(t.adb.path), javaBin],
	)
	return {
		command: path.join(javaBin, exe('java')),
		args: [
			'--enable-native-access=ALL-UNNAMED',
			'-classpath',
			path.join(t.maestro.path, 'lib', '*'),
			'maestro.cli.AppKt',
		],
		env,
	}
}

async function findTool(id: ToolId, opts: ToolOptions): Promise<ToolStatus> {
	const env = opts.env ?? process.env
	const override = overrideFor(id, env)
	if (override) {
		const tool = await check(id, override, 'override')
		return tool ?? { id, missing: true, reason: `${override} doesn't work` }
	}
	let tooOld: string | undefined
	if (!opts.ignoreInstalled) {
		for (const candidate of await installedCandidates(id, env)) {
			const tool = await check(id, candidate, 'installed')
			if (!tool) continue
			if (atLeast(tool.version, tools[id].minVersion)) return tool
			tooOld ??= tool.version
		}
	}
	const cached = await fromCache(id, opts)
	if (cached) return cached
	return {
		id,
		missing: true,
		reason: tooOld ? `version ${tooOld} is too old` : 'not found',
	}
}

/** ADB and MAESTRO name a tool to use as is; JAVA_HOME is only a candidate. */
function overrideFor(
	id: ToolId,
	env: NodeJS.ProcessEnv = process.env,
): string | undefined {
	return id === 'adb' ? env.ADB : id === 'maestro' ? env.MAESTRO : undefined
}

function cachePath(id: ToolId, opts: ToolOptions): string {
	const dir = opts.cacheDir ?? defaultCacheDir(opts.env)
	return path.join(dir, 'tools', `${id}-${tools[id].version}`)
}

async function fromCache(
	id: ToolId,
	opts: ToolOptions,
): Promise<ResolvedTool | undefined> {
	const dir = cachePath(id, opts)
	const target =
		id === 'adb'
			? path.join(dir, exe('adb'))
			: id === 'java'
				? path.join(dir, javaHomeInArchive)
				: dir
	if (!(await exists(target))) return undefined
	return check(id, target, 'cache')
}

async function installedCandidates(
	id: ToolId,
	env: NodeJS.ProcessEnv,
): Promise<string[]> {
	if (id === 'adb') return [...onPath(exe('adb'), env), ...adbCandidates(env)]
	if (id === 'maestro') {
		const home = env.HOME ?? env.USERPROFILE
		return [
			...onPath(maestroLauncher, env),
			...(home ? [path.join(home, '.maestro', 'bin', maestroLauncher)] : []),
		]
	}
	const homes: string[] = []
	if (env.JAVA_HOME) homes.push(env.JAVA_HOME)
	if (javaHomeLister) {
		const r = await capture(javaHomeLister.command, javaHomeLister.args).catch(
			() => undefined,
		)
		if (r?.code === 0) homes.push(...r.stdout.split('\n').filter(Boolean))
	} else {
		for (const java of onPath(exe('java'), env)) homes.push(java)
	}
	return homes
}

function onPath(name: string, env: NodeJS.ProcessEnv): string[] {
	return pathDirs(env).map((d) => path.join(d, name))
}

/** Confirm a candidate works and read its version; undefined if it doesn't. */
async function check(
	id: ToolId,
	candidate: string,
	source: ToolSource,
): Promise<ResolvedTool | undefined> {
	if (!(await exists(candidate))) return undefined
	if (id === 'adb') {
		const r = await capture(candidate, ['version']).catch(() => undefined)
		const version = r?.code === 0 ? parseAdbVersion(r.stdout) : undefined
		return version ? { id, version, source, path: candidate } : undefined
	}
	if (id === 'java') {
		// A java executable on PATH stands for the home two folders up.
		let home = candidate
		if ((await stat(candidate)).isFile())
			home = path.dirname(path.dirname(await realpath(candidate)))
		const r = await capture(path.join(home, 'bin', exe('java')), [
			'-version',
		]).catch(() => undefined)
		const version = r?.code === 0 ? parseJavaVersion(r.stderr) : undefined
		return version ? { id, version, source, path: home } : undefined
	}
	// Maestro: a launcher (bin/maestro) or its home; the version is in the jar name.
	let home = candidate
	if ((await stat(candidate)).isFile())
		home = path.dirname(path.dirname(await realpath(candidate)))
	const jars = await readdir(path.join(home, 'lib')).catch(() => [])
	const version = parseMaestroJar(jars)
	return version ? { id, version, source, path: home } : undefined
}

/** `adb version` → platform-tools version, e.g. "37.0.0" from "Version 37.0.0-14910828". */
export function parseAdbVersion(output: string): string | undefined {
	return /^Version (\d+\.\d+\.\d+)/m.exec(output)?.[1]
}

/** `java -version` (stderr) → "17.0.20.1", or "1.8.0_402" for Java 8. */
export function parseJavaVersion(output: string): string | undefined {
	return /version "([^"]+)"/.exec(output)?.[1]
}

export function parseMaestroJar(files: string[]): string | undefined {
	for (const f of files) {
		const m = /^maestro-cli-(\d+\.\d+\.\d+)\.jar$/.exec(f)
		if (m) return m[1]
	}
	return undefined
}

/** Compare dotted versions numerically; Java's "1.8.0_402" counts as 8. */
export function atLeast(version: string, min: string): boolean {
	const parts = (v: string) => {
		const nums = v.split(/[.+_-]/).map((n) => Number.parseInt(n, 10) || 0)
		return nums[0] === 1 && nums.length > 1 ? nums.slice(1) : nums
	}
	const a = parts(version)
	const b = parts(min)
	for (let i = 0; i < Math.max(a.length, b.length); i++) {
		const x = a[i] ?? 0
		const y = b[i] ?? 0
		if (x !== y) return x > y
	}
	return true
}

async function exists(p: string): Promise<boolean> {
	try {
		await stat(p)
		return true
	} catch {
		return false
	}
}
