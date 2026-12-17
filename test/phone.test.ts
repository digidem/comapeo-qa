import assert from 'node:assert/strict'
import { chmod, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { Adb } from '../src/adb.ts'
import { AndroidPhone } from '../src/device.ts'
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
		device: new AndroidPhone(new Adb('comapeo-qa-test-no-adb'), 'TEST0001'),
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
