import assert from 'node:assert/strict'
import { chmod, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { Adb } from '../src/adb.ts'
import { MaestroPhone } from '../src/phone.ts'

async function phoneWith(script: string, stepTimeoutMs?: number) {
	const dir = await mkdtemp(path.join(tmpdir(), 'comapeo-qa-'))
	const maestro = path.join(dir, 'maestro')
	await writeFile(maestro, `#!/bin/sh\n${script}\n`)
	await chmod(maestro, 0o755)
	return new MaestroPhone({
		serial: 'TEST0001',
		label: 'A',
		name: 'Phone A TEST',
		appId: 'com.example',
		flowsDir: dir,
		outDir: dir,
		maestro: { command: maestro, args: [], env: process.env },
		adb: new Adb('comapeo-qa-test-no-adb'),
		...(stepTimeoutMs ? { stepTimeoutMs } : {}),
	})
}

const posix = { skip: process.platform === 'win32' }

test('run passes through exit status', posix, async () => {
	assert.equal((await (await phoneWith('exit 0')).run('x')).ok, true)
	assert.equal((await (await phoneWith('exit 1')).run('x')).ok, false)
})

test('a hung flow is killed and marked timed out', posix, async () => {
	const phone = await phoneWith('sleep 30', 300)
	const started = Date.now()
	const result = await phone.run('x')
	assert.equal(result.ok, false)
	assert.equal(result.timedOut, true)
	assert.ok(Date.now() - started < 5000)
})

test('flows on one phone run one at a time', posix, async () => {
	const phone = await phoneWith('sleep 0.2')
	const started = Date.now()
	await Promise.all([phone.run('x'), phone.run('y')])
	assert.ok(Date.now() - started >= 400)
})

test('a flow that fails before any step is retried once', posix, async () => {
	const dir = await mkdtemp(path.join(tmpdir(), 'comapeo-qa-'))
	const calls = path.join(dir, 'calls')
	const phone = await phoneWith(
		`echo "$*" >> ${calls}\nn=$(wc -l < ${calls})\nif [ $n -eq 2 ]; then echo "Failure calling service package: Broken pipe (32)"; exit 1; fi\necho "Tap... COMPLETED"`,
	)
	assert.equal((await phone.run('x')).ok, true)
	const result = await phone.run('y')
	assert.equal(result.ok, true)
	assert.equal(result.retried, true)
	const lines = (await readFile(calls, 'utf8')).trim().split('\n')
	assert.equal(lines.length, 3)
})

test('a flow that fails after steps ran is not retried', posix, async () => {
	const dir = await mkdtemp(path.join(tmpdir(), 'comapeo-qa-'))
	const calls = path.join(dir, 'calls')
	const phone = await phoneWith(
		`echo "$*" >> ${calls}\necho "Tap on Next... FAILED"\nexit 1`,
	)
	const result = await phone.run('x')
	assert.equal(result.ok, false)
	assert.equal(result.retried, undefined)
	assert.equal((await readFile(calls, 'utf8')).trim().split('\n').length, 1)
})
