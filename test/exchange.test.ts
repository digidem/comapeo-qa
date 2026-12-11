import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import type { FlowEnv, FlowResult, Phone } from '../src/phone.ts'
import { createContext } from '../src/scenario.ts'
import { exchange } from '../src/scenarios/exchange.ts'

function fakePhone(
	label: string,
	events: string[],
	fail = new Set<string>(),
): Phone {
	return {
		serial: `TEST-${label}`,
		label,
		name: `Phone ${label} TEST`,
		async run(flow: string, env: FlowEnv = {}): Promise<FlowResult> {
			events.push(`start ${label} ${flow} ${JSON.stringify(env)}`)
			await sleep(1)
			events.push(`end ${label} ${flow}`)
			return { ok: !fail.has(flow), durationMs: 1, log: `${label}-${flow}.log` }
		},
	}
}

const idx = (events: string[], prefix: string) =>
	events.findIndex((e) => e.startsWith(prefix))

test('exchange: invite, then observations, exchange together, both check both', async () => {
	const events: string[] = []
	const a = fakePhone('A', events)
	const b = fakePhone('B', events)
	const { ctx, steps } = createContext(() => {})
	await exchange.run(ctx, [a, b], {})

	assert.ok(
		idx(events, 'end B accept-invite') <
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
	assert.equal(steps.length, 6 + 4 + 2 + 4)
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
