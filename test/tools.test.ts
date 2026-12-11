import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { DownloadFailed, ToolsMissing } from '../src/errors.ts'
import { javaHomeInArchive } from '../src/platform.ts'
import { install } from '../src/tools/download.ts'
import { tools } from '../src/tools/manifest.ts'
import {
	parseAdbVersion,
	parseJavaVersion,
	parseMaestroJar,
	prepareTools,
	requireTools,
	type ToolSource,
} from '../src/tools/resolve.ts'
import { atLeast } from '../src/version.ts'

const posix = { skip: process.platform === 'win32' }

test('parses tool versions', () => {
	assert.equal(
		parseAdbVersion(
			'Android Debug Bridge version 1.0.41\nVersion 37.0.0-14910828\nInstalled as /x/adb\n',
		),
		'37.0.0',
	)
	assert.equal(
		parseJavaVersion(
			'openjdk version "17.0.20.1" 2026-08-18 LTS\nOpenJDK Runtime Environment',
		),
		'17.0.20.1',
	)
	assert.equal(parseJavaVersion('java version "1.8.0_402"'), '1.8.0_402')
	assert.equal(
		parseMaestroJar(['maestro-client.jar', 'maestro-cli-2.11.0.jar']),
		'2.11.0',
	)
	assert.equal(parseMaestroJar(['maestro-client.jar']), undefined)
})

test('compares versions', () => {
	assert.ok(atLeast('17.0.20.1', '17'))
	assert.ok(atLeast('21', '17'))
	assert.ok(!atLeast('1.8.0_402', '17'))
	assert.ok(!atLeast('11.0.2', '17'))
	assert.ok(atLeast('2.13.0', '2.11.0'))
	assert.ok(!atLeast('2.9.1', '2.11.0'))
	assert.ok(atLeast('37.0.0', '34.0.0'))
})

async function script(file: string, body: string) {
	await mkdir(path.dirname(file), { recursive: true })
	await writeFile(file, `#!/bin/sh\n${body}\n`)
	await chmod(file, 0o755)
}

/** A cache folder laid out as `prepare` leaves it, with stand-in tools. */
async function fakeCache() {
	const cacheDir = await mkdtemp(path.join(tmpdir(), 'comapeo-qa-cache-'))
	const dir = (id: keyof typeof tools) =>
		path.join(cacheDir, 'tools', `${id}-${tools[id].version}`)
	await script(
		path.join(dir('adb'), 'adb'),
		'echo "Android Debug Bridge version 1.0.41"; echo "Version 37.0.3-1"',
	)
	await script(
		path.join(dir('java'), javaHomeInArchive, 'bin', 'java'),
		'echo \'openjdk version "17.0.21.1" 2026-10-21\' >&2',
	)
	await mkdir(path.join(dir('maestro'), 'lib'), { recursive: true })
	await writeFile(
		path.join(dir('maestro'), 'lib', 'maestro-cli-2.11.0.jar'),
		'',
	)
	return cacheDir
}

const offline = () => Promise.reject(new Error('offline'))

test('a prepared cache needs no network', posix, async () => {
	const cacheDir = await fakeCache()
	let fetched = 0
	const found = await prepareTools({
		cacheDir,
		env: {},
		ignoreInstalled: true,
		download: true,
		fetch: () => {
			fetched++
			return offline()
		},
	})
	assert.equal(fetched, 0)
	const sources: Record<string, ToolSource | 'missing'> = {}
	for (const t of Object.values(found))
		sources[t.id] = 'missing' in t ? 'missing' : t.source
	assert.deepEqual(sources, { adb: 'cache', java: 'cache', maestro: 'cache' })
})

test('an empty cache with no network fails with a clear error', async () => {
	const cacheDir = await mkdtemp(path.join(tmpdir(), 'comapeo-qa-cache-'))
	await assert.rejects(
		requireTools({ cacheDir, env: {}, ignoreInstalled: true }),
		ToolsMissing,
	)
	await assert.rejects(
		prepareTools({
			cacheDir,
			env: {},
			ignoreInstalled: true,
			download: true,
			fetch: offline,
		}),
		DownloadFailed,
	)
})

test('an override that does not work is not replaced by a download', async () => {
	const cacheDir = await mkdtemp(path.join(tmpdir(), 'comapeo-qa-cache-'))
	const found = await prepareTools({
		cacheDir,
		env: { ADB: path.join(cacheDir, 'nope') },
		ignoreInstalled: true,
		download: true,
		fetch: offline,
		platform: 'none',
	})
	assert.ok('missing' in found.adb)
})

async function tarball() {
	const src = await mkdtemp(path.join(tmpdir(), 'comapeo-qa-src-'))
	await script(path.join(src, 'thing-1.0', 'bin', 'thing'), 'echo hi')
	const file = path.join(src, 'thing.tar.gz')
	execFileSync('tar', ['-czf', file, '-C', src, 'thing-1.0'])
	const bytes = await readFile(file)
	return {
		bytes,
		archive: {
			url: 'https://example.invalid/thing.tar.gz',
			sha256: createHash('sha256').update(bytes).digest('hex'),
			size: bytes.length,
		},
	}
}

test('install unpacks the one top folder into place', posix, async () => {
	const { bytes, archive } = await tarball()
	const dest = path.join(
		await mkdtemp(path.join(tmpdir(), 'comapeo-qa-dest-')),
		'tools',
		'thing-1.0',
	)
	const seen: number[] = []
	await install(archive, dest, {
		fetch: async () => new Response(bytes),
		onProgress: (p) => seen.push(p.received),
	})
	assert.equal(seen.at(-1), bytes.length)
	const out = execFileSync(path.join(dest, 'bin', 'thing'), {
		encoding: 'utf8',
	})
	assert.equal(out.trim(), 'hi')
})

test('install rejects a file that fails its checksum', posix, async () => {
	const { bytes, archive } = await tarball()
	const dest = path.join(
		await mkdtemp(path.join(tmpdir(), 'comapeo-qa-dest-')),
		'thing',
	)
	await assert.rejects(
		install({ ...archive, sha256: '0'.repeat(64) }, dest, {
			fetch: async () => new Response(bytes),
		}),
		DownloadFailed,
	)
})
