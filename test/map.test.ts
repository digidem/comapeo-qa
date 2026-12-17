import assert from 'node:assert/strict'
import { stat } from 'node:fs/promises'
import { test } from 'node:test'

import { createContext } from '../src/scenario.ts'
import { map } from '../src/scenarios/map.ts'
import { fakePhone } from './fake-phone.ts'

const idx = (events: string[], prefix: string) =>
	events.findIndex((e) => e.startsWith(prefix))

test('map: A imports the map, then B receives it from A and checks it', async () => {
	const events: string[] = []
	const a = fakePhone('A', events)
	const b = fakePhone('B', events)
	let pushed = ''
	a.addToDownloads = async (file) => {
		pushed = file
	}
	const { ctx } = createContext(() => {})
	await map.run(ctx, [a, b], {})
	assert.ok((await stat(pushed)).size > 100_000)
	assert.ok(
		idx(events, 'end B join-invite') < idx(events, 'start A import-map'),
	)
	const send = idx(events, 'start A send-map {"PEER_NAME":"Phone B TEST"}')
	const receive = idx(
		events,
		'start B receive-map {"SENDER_NAME":"Phone A TEST"}',
	)
	assert.ok(idx(events, 'end A import-map') < send)
	assert.ok(receive >= 0 && receive < idx(events, 'end A send-map'))
	assert.ok(idx(events, 'end B receive-map') < idx(events, 'start B check-map'))
})
