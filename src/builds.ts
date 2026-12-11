import { mkdir, readdir, stat } from 'node:fs/promises'
import path from 'node:path'

import type { Adb } from './adb.ts'
import { type ApkInfo, readApk } from './apk.ts'
import { CommandFailed, InstallFailed } from './errors.ts'
import { defaultCacheDir } from './platform.ts'
import {
	type DownloadOptions,
	downloadTo,
	type FetchLike,
} from './tools/download.ts'

const RELEASES =
	'https://api.github.com/repos/digidem/comapeo-mobile/releases?per_page=10'

export interface Release {
	tag: string
	publishedAt: string
	prerelease: boolean
	apk: { name: string; url: string; size: number; sha256?: string }
}

/** Recent comapeo-mobile releases that carry an APK. */
export async function listReleases(
	fetchImpl: FetchLike = fetch,
): Promise<Release[]> {
	const res = await fetchImpl(RELEASES)
	if (!res.ok) throw new Error(`GitHub answered ${res.status}`)
	const body = (await res.json()) as Array<{
		tag_name: string
		published_at: string
		prerelease: boolean
		draft: boolean
		assets: Array<{
			name: string
			browser_download_url: string
			size: number
			digest?: string | null
		}>
	}>
	const releases: Release[] = []
	for (const r of body) {
		if (r.draft) continue
		const a = r.assets.find((x) => x.name.endsWith('.apk'))
		if (!a) continue
		const sha256 = a.digest?.startsWith('sha256:')
			? a.digest.slice(7)
			: undefined
		releases.push({
			tag: r.tag_name,
			publishedAt: r.published_at,
			prerelease: r.prerelease,
			apk: {
				name: a.name,
				url: a.browser_download_url,
				size: a.size,
				...(sha256 ? { sha256 } : {}),
			},
		})
	}
	return releases
}

function apkCacheDir(cacheDir = defaultCacheDir()): string {
	return path.join(cacheDir, 'apks')
}

export interface LocalApk extends ApkInfo {
	file: string
}

/** APKs downloaded earlier, newest first; unreadable files are skipped. */
export async function cachedApks(cacheDir?: string): Promise<LocalApk[]> {
	const dir = apkCacheDir(cacheDir)
	const files = (await readdir(dir).catch(() => [])).filter((f) =>
		f.endsWith('.apk'),
	)
	const out: Array<{ apk: LocalApk; mtime: number }> = []
	for (const f of files) {
		const file = path.join(dir, f)
		const info = await readApk(file).catch(() => undefined)
		if (info)
			out.push({ apk: { ...info, file }, mtime: (await stat(file)).mtimeMs })
	}
	return out.sort((a, b) => b.mtime - a.mtime).map((x) => x.apk)
}

/** Download a release or a link (an EAS build) into the APK cache. */
export async function downloadApk(
	source: { url: string; name?: string; size?: number; sha256?: string },
	opts: DownloadOptions & { cacheDir?: string } = {},
): Promise<string> {
	const dir = apkCacheDir(opts.cacheDir)
	await mkdir(dir, { recursive: true })
	const fromUrl = path.basename(new URL(source.url).pathname)
	const name =
		source.name ??
		(fromUrl.endsWith('.apk') ? fromUrl : `download-${Date.now()}.apk`)
	const file = path.join(dir, name)
	const have = await stat(file).catch(() => undefined)
	if (have && source.size === have.size) return file
	await downloadTo(
		source.url,
		file,
		{
			...(source.sha256 ? { sha256: source.sha256 } : {}),
			...(source.size ? { size: source.size } : {}),
		},
		opts,
	)
	return file
}

/** Install with -r (keeps data). Never uninstalls: that would delete the tester's data. */
export async function installApk(
	adb: Adb,
	serial: string,
	file: string,
): Promise<void> {
	try {
		const out = await adb.exec(['-s', serial, 'install', '-r', file])
		if (!/\bSuccess\b/.test(out))
			throw new InstallFailed({ reason: explainInstall(out) })
	} catch (err) {
		if (err instanceof CommandFailed)
			throw new InstallFailed({ reason: explainInstall(err.message) })
		throw err
	}
}

export function explainInstall(output: string): string {
	if (output.includes('INSTALL_FAILED_UPDATE_INCOMPATIBLE'))
		return 'the phone already has this app from a different build, signed differently. Android only replaces it after it is uninstalled, which deletes its data, so the tool leaves that to you.'
	if (output.includes('INSTALL_FAILED_VERSION_DOWNGRADE'))
		return 'the phone has a newer version of this app. Android only installs an older one after the newer is uninstalled, which deletes its data, so the tool leaves that to you.'
	if (output.includes('INSUFFICIENT_STORAGE'))
		return 'the phone is out of storage space.'
	if (output.includes('INSTALL_FAILED_USER_RESTRICTED'))
		return 'the phone refused the install. On Xiaomi and some other phones, turn on "Install via USB" in developer options.'
	const code = /INSTALL_[A-Z_]+/.exec(output)?.[0]
	return code
		? `Android said ${code}.`
		: (output.trim().split('\n').pop() ?? 'unknown error')
}
