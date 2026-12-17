import assert from 'node:assert/strict'
import { chmod, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { runScenario } from '../src/run.ts'
import type { ToolId } from '../src/tools/manifest.ts'

// A crash reader left running would keep this test file from ending.
test(
	'an error that is not a failed step stops the crash readers',
	{ skip: process.platform === 'win32', timeout: 20_000 },
	async () => {
		const dir = await mkdtemp(path.join(tmpdir(), 'comapeo-qa-'))
		const adb = path.join(dir, 'adb')
		await writeFile(
			adb,
			`#!/bin/sh
case "$*" in
  "devices -l") printf 'TEST0001 device\\nTEST0002 device\\n';;
  *"dumpsys package"*) echo "versionName=14.2";;
  *"date +%s"*) date +%s;;
  *logcat*) echo $$ >> ${dir}/readers; exec sleep 60;;
esac
`,
		)
		await chmod(adb, 0o755)
		const tool = (id: ToolId, file: string) => ({
			id,
			version: '1',
			source: 'override' as const,
			path: file,
		})
		await assert.rejects(
			runScenario({
				scenario: 'invite',
				serials: ['TEST0001', 'TEST0002'],
				appId: 'com.example',
				outRoot: dir,
				onEvent: () => {},
				tools: {
					adb: tool('adb', adb),
					java: tool('java', path.join(dir, 'no-java')),
					maestro: tool('maestro', dir),
				},
			}),
			/ENOENT/,
		)
		const readers = (await readFile(path.join(dir, 'readers'), 'utf8'))
			.trim()
			.split('\n')
		assert.equal(readers.length, 2)
		for (const pid of readers)
			assert.throws(() => process.kill(Number(pid), 0), /ESRCH/)
	},
)
