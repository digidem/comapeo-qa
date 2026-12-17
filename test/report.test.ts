import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { writeReport } from '../src/report.ts'
import type { RunResult } from '../src/run.ts'
import { Scrubber } from '../src/scrub.ts'

const posix = { skip: process.platform === 'win32' }

async function fakeRun(): Promise<RunResult> {
	const outDir = await mkdtemp(path.join(tmpdir(), 'comapeo-qa-report-'))
	// "ABC" encodes to "QUJD": an owner name of QUJD must not break the image.
	const shot = path.join(outDir, 'shot.png')
	await writeFile(shot, 'ABC')
	await writeFile(
		path.join(outDir, 'A-120000-send-invite.log'),
		`Running on TEST0001AAA\nPeer QUJD at 192.168.1.23, cache ${homedir()}/x\n`,
	)
	await writeFile(
		path.join(outDir, 'A-crash.txt'),
		[
			'  1700000010.000  4852  4852 E AndroidRuntime: Process: com.example, PID: 4852',
			'  1700000011.000  9999  9999 E AndroidRuntime: Process: com.private.bank, PID: 9999',
		].join('\n'),
	)
	return {
		ok: false,
		scenario: 'invite',
		title: 'Invite',
		appId: 'com.example',
		started: '2026-12-11T12:00:00.000Z',
		finished: '2026-12-11T12:03:00.000Z',
		outDir,
		steps: [
			{
				phone: 'A',
				flow: 'send-invite',
				startedAt: 0,
				ok: false,
				durationMs: 1000,
				log: 'x',
				screenshot: shot,
			},
		],
		phones: [
			{
				label: 'A',
				name: 'Phone A KXQT',
				serial: 'TEST0001AAA',
				manufacturer: 'samsung',
				model: 'SM-X100',
				os: 'Android 14',
				appVersion: '14.2',
				ownerNames: ['QUJD'],
				ip: '192.168.1.23',
				clockAtStart: 1700000000,
			},
		],
		failures: ['send-invite on phone A'],
		crashes: [
			{
				phone: 'A',
				at: 1700000010,
				kind: 'java',
				process: 'com.example',
				pid: 4852,
				summary: 'boom',
			},
		],
		warnings: [],
		tools: {} as RunResult['tools'],
	}
}

test('report and zip are scrubbed, with the image intact', posix, async () => {
	const r = await fakeRun()
	const { html, zip } = await writeReport(r)
	const page = await readFile(html, 'utf8')
	assert.ok(page.includes('data:image/png;base64,QUJD'))
	assert.ok(!page.includes('TEST0001AAA'))
	const log = execFileSync(
		'unzip',
		['-p', zip, 'logs/A-120000-send-invite.log'],
		{
			encoding: 'utf8',
		},
	)
	assert.equal(
		log,
		'Running on <Phone A>\nPeer <Phone A name> at <Phone A IP>, cache ~/x\n',
	)
	const crash = execFileSync('unzip', ['-p', zip, 'crash/A-crash.txt'], {
		encoding: 'utf8',
	})
	assert.match(crash, /com\.example/)
	assert.doesNotMatch(crash, /com\.private\.bank/)
	const names = execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8' })
	assert.match(names, /screenshots\/1-A-send-invite\.png/)
})

test('a secret that is part of a label is not a leak', () => {
	const s = new Scrubber([{ value: 'user', replacement: '<user>' }])
	const out = s.text('home of user')
	assert.equal(out, 'home of <user>')
	s.assertClean('x', out)
})
