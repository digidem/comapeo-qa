import assert from 'node:assert/strict'
import { mkdtemp, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { createContext, type StepRecord } from '../src/scenario.ts'
import {
	threePhone,
	threePhoneMap,
	threePhoneSync,
} from '../src/scenarios/three-phone.ts'
import { fakePhone } from './fake-phone.ts'

const SETTLES = 'send-invite-settles'
const STUCK =
	'Assert that "Waiting for Device to Accept Invite" is not visible... FAILED'

function inOrder(events: string[], ...prefixes: string[]) {
	let from = 0
	for (const p of prefixes) {
		const i = events.findIndex((e, n) => n >= from && e.startsWith(p))
		assert.ok(i >= 0, `"${p}" after event ${from}`)
		from = i + 1
	}
}

/** Skips the stagger between the map offers. */
function context() {
	const recorded: StepRecord[] = []
	const warnings: string[] = []
	const made = createContext(
		(s) => recorded.push(s),
		undefined,
		undefined,
		(w) => warnings.push(w),
	)
	made.ctx.sleep = async () => {}
	return { ...made, recorded, warnings }
}

async function logFile(content: string) {
	const dir = await mkdtemp(path.join(tmpdir(), 'comapeo-qa-log-'))
	const file = path.join(dir, 'flow.log')
	await writeFile(file, content)
	return file
}

test('sync: B is a coordinator, and C gets the Tree only while A is stopped', async () => {
	const events: string[] = []
	const phones = ['A', 'B', 'C'].map((l) => fakePhone(l, events))
	const { ctx } = context()
	await threePhoneSync.run(ctx, phones, {})
	const invites = events.filter((e) => / send-invite /.test(e))
	assert.match(invites[0]!, /^start A .*"Phone B TEST","ROLE":"Coordinator"/)
	assert.match(invites[1]!, /^start B .*"Phone C TEST","ROLE":"Participant"/)
	inOrder(
		events,
		'end C check-team',
		'stop C',
		'start A create-observation {"CATEGORY":"Tree"}',
		'end B exchange',
		'end B check-observations',
		'stop A',
		'start C home',
		'end C exchange',
		'start C check-observations {"CATEGORY_1":"Tree"}',
		'start A home',
		'start C create-observation {"CATEGORY":"Fungi"}',
		'start A check-observations {"CATEGORY_1":"Tree","CATEGORY_2":"Animal","CATEGORY_3":"Plant","CATEGORY_4":"Fungi"}',
	)
})

test('map: A imports and sends to B, then B sends to C', async () => {
	const events: string[] = []
	const phones = ['A', 'B', 'C'].map((l) => fakePhone(l, events))
	let pushed = ''
	phones[0]!.addToDownloads = async (file) => {
		pushed = file
	}
	const { ctx } = context()
	await threePhoneMap.run(ctx, phones, {})
	assert.ok((await stat(pushed)).size > 100_000)
	inOrder(
		events,
		'end A import-map',
		'start A send-map {"PEER_NAME":"Phone B TEST"}',
		'end B check-map',
		'start B send-map {"PEER_NAME":"Phone C TEST"}',
		'end C check-map',
	)
})

async function compete(stuck: string[], log: string) {
	const events: string[] = []
	const file = await logFile(log)
	const phones = ['A', 'B', 'C'].map((l) =>
		fakePhone(
			l,
			events,
			new Set(stuck.includes(l) ? [SETTLES] : []),
			{},
			{ [SETTLES]: file },
		),
	)
	const c = context()
	await threePhone.run(c.ctx, phones, {})
	return { ...c, events }
}

for (const label of ['A', 'B'])
	test(`compete: ${label} alone stuck waiting is the known bug`, async () => {
		const { failures, steps, warnings, events } = await compete([label], STUCK)
		assert.deepEqual(failures, [])
		assert.deepEqual(warnings, [])
		assert.deepEqual(
			steps.filter((s) => s.knownBug).map((s) => s.phone),
			[label],
		)
		const onboardings = events.filter((e) => e.startsWith('start C onboarding'))
		assert.equal(onboardings.length, 2)
		assert.notEqual(onboardings[0], onboardings[1])
	})

test('compete: both inviters stuck is a failure, and the map offers still run', async () => {
	const { failures, steps, recorded, events } = await compete(['A', 'B'], STUCK)
	assert.equal(failures.length, 2)
	assert.ok(steps.every((s) => !s.knownBug))
	assert.equal(recorded.length, steps.length)
	assert.ok(events.some((e) => /^start B send-map .*Map declined\./.test(e)))
})

test('compete: one inviter failing in another way is a failure', async () => {
	const { failures } = await compete(
		['B'],
		'Assert that "Something Went Wrong" is not visible... FAILED',
	)
	assert.deepEqual(failures, ['send-invite-settles on phone B'])
})

test('compete: says when the known bug did not happen', async () => {
	const { failures, warnings } = await compete([], '')
	assert.deepEqual(failures, [])
	assert.match(warnings.join(), /may be fixed/)
})
