import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, readdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import { DownloadFailed } from '../errors.ts'
import { capture, extractCommand } from '../platform.ts'
import type { Archive } from './manifest.ts'

export type FetchLike = (url: string) => Promise<Response>

export interface Progress {
	received: number
	total: number
}

/** Download, check size and sha256, then unpack into `dest`, which must not exist yet. */
export async function install(
	archive: Archive,
	dest: string,
	opts: DownloadOptions = {},
): Promise<void> {
	const downloads = path.join(path.dirname(dest), '.downloads')
	await mkdir(downloads, { recursive: true })
	const file = path.join(
		downloads,
		path.basename(new URL(archive.url).pathname),
	)
	try {
		await downloadTo(archive.url, file, archive, opts)
		const staging = `${dest}.partial`
		await rm(staging, { recursive: true, force: true })
		await mkdir(staging, { recursive: true })
		const { command, args } = extractCommand(file, staging)
		const result = await capture(command, args)
		if (result.code !== 0)
			throw new DownloadFailed({
				url: archive.url,
				reason: `unpacking failed: ${(result.stderr || result.stdout).trim()}`,
			})
		// Each archive holds one top folder (platform-tools/, maestro/, jdk-…-jre/).
		const top = await readdir(staging)
		if (top.length !== 1)
			throw new DownloadFailed({
				url: archive.url,
				reason: `expected one folder in the archive, found ${top.length}`,
			})
		// A broken earlier install would block the rename.
		await rm(dest, { recursive: true, force: true })
		await rename(path.join(staging, top[0] as string), dest)
		await rm(staging, { recursive: true, force: true })
	} finally {
		await rm(file, { force: true })
	}
}

export interface DownloadOptions {
	fetch?: FetchLike
	onProgress?: (p: Progress) => void
}

/**
 * Stream `url` to `file`, checking size and sha256 when given. Writes to a
 * `.part` file first, so `file` only appears complete.
 */
export async function downloadTo(
	url: string,
	file: string,
	expected: { sha256?: string; size?: number },
	{ fetch: fetchImpl = fetch, onProgress }: DownloadOptions = {},
): Promise<void> {
	let res: Response
	try {
		res = await fetchImpl(url)
	} catch (err) {
		throw new DownloadFailed({
			url,
			reason: `no connection (${err instanceof Error ? err.message : String(err)})`,
		})
	}
	if (!res.ok || !res.body)
		throw new DownloadFailed({ url, reason: `server answered ${res.status}` })
	const total = expected.size ?? Number(res.headers.get('content-length') ?? 0)
	const hash = createHash('sha256')
	let received = 0
	const meter = new Transform({
		transform(chunk: Buffer, _enc, done) {
			hash.update(chunk)
			received += chunk.length
			onProgress?.({ received, total })
			done(null, chunk)
		},
	})
	const part = `${file}.part`
	try {
		await pipeline(
			Readable.fromWeb(res.body as import('node:stream/web').ReadableStream),
			meter,
			createWriteStream(part),
		)
		const sha256 = hash.digest('hex')
		if (
			(expected.size !== undefined && received !== expected.size) ||
			(expected.sha256 !== undefined && sha256 !== expected.sha256)
		)
			throw new DownloadFailed({
				url,
				reason: `the file didn't match its checksum (got ${received} bytes, sha256 ${sha256})`,
			})
		await rename(part, file)
	} finally {
		await rm(part, { force: true })
	}
}
