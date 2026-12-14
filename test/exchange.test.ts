import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createContext } from '../src/scenario.ts'
import { exchange } from '../src/scenarios/exchange.ts'
import { fakePhone } from './fake-phone.ts'

const idx = (events: string[], prefix: string) =>
	events.findIndex((e) => e.startsWith(prefix))

test('exchange: invite, then observations, exchange together, both check both', async () => {
	const events: string[] = []
	const a = fakePhone('A', events)
	const b = fakePhone('B', events)
	const { ctx, steps } = createContext(() => {})
	await exchange.run(ctx, [a, b], {})

	assert.ok(
		idx(events, 'end B join-invite') <
			idx(events, 'start A create-observation'),
	)
	assert.match(
		events[idx(events, 'start A create-observation')]!,
		/"CATEGORY":"Tree"/,
	)
	assert.match(
		events[idx(events, 'start B create-observation')]!,
		/"CATEGORY":"Animal"/,
	)
	for (const p of ['A', 'B'])
		assert.ok(
			idx(events, `end ${p} create-observation`) <
				idx(events, 'start A exchange'),
		)
	// Both exchange screens are open at once.
	assert.ok(idx(events, 'start B exchange') < idx(events, 'end A exchange'))
	for (const p of ['A', 'B'])
		assert.match(
			events[idx(events, `start ${p} check-observations`)]!,
			/"CATEGORY_1":"Tree","CATEGORY_2":"Animal"/,
		)
	assert.equal(steps.length, 5 + 4 + 2 + 4)
})

test('exchange: a failed invite stops before observations', async () => {
	const events: string[] = []
	const a = fakePhone('A', events, new Set(['create-project']))
	const b = fakePhone('B', events)
	const { ctx } = createContext(() => {})
	await assert.rejects(
		exchange.run(ctx, [a, b], {}),
		/create-project on phone A/,
	)
	assert.equal(idx(events, 'start A create-observation'), -1)
})
