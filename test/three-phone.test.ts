import assert from 'node:assert/strict'
import { stat } from 'node:fs/promises'
import { test } from 'node:test'

import { createContext } from '../src/scenario.ts'
import {
	threePhone,
	threePhoneMap,
	threePhoneSync,
} from '../src/scenarios/three-phone.ts'
import { fakePhone } from './fake-phone.ts'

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
	const made = createContext(() => {})
	made.ctx.sleep = async () => {}
	return made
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

test('compete: A and B invite a new C, both list it, and B hears its map was declined', async () => {
	const events: string[] = []
	const phones = ['A', 'B', 'C'].map((l) => fakePhone(l, events))
	await threePhone.run(context().ctx, phones, {})
	const onboardings = events.filter((e) => e.startsWith('start C onboarding'))
	assert.equal(onboardings.length, 2)
	const newName = /Phone C [A-Z]{4}/.exec(onboardings[1]!)![0]
	for (const l of ['A', 'B'])
		inOrder(
			events,
			`start C onboarding {"DEVICE_NAME":"${newName}"}`,
			`start ${l} send-invite {"PEER_NAME":"${newName}"`,
			`start ${l} check-team {"MEMBER_1":"${newName}"}`,
		)
	assert.ok(events.some((e) => /^start B send-map .*Map declined\./.test(e)))
})
