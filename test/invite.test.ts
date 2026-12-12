import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StepFailed } from '../src/errors.ts'
import { createContext } from '../src/scenario.ts'
import { invite } from '../src/scenarios/invite.ts'
import { fakePhone } from './fake-phone.ts'

const idx = (events: string[], prefix: string) =>
	events.findIndex((e) => e.startsWith(prefix))

test('invite: order and values', async () => {
	const events: string[] = []
	const a = fakePhone('A', events)
	const b = fakePhone('B', events, undefined, { 'send-invite': 20 })
	const { ctx, steps } = createContext(() => {})
	await invite.run(ctx, [a, b], {})

	assert.ok(idx(events, 'start B onboarding') < idx(events, 'end A onboarding'))
	assert.ok(
		idx(events, 'end B onboarding') < idx(events, 'start A create-project'),
	)
	assert.ok(
		idx(events, 'end A create-project') <
			idx(events, 'start B wait-for-invite'),
	)
	assert.ok(
		idx(events, 'start A send-invite') < idx(events, 'end B wait-for-invite'),
	)
	assert.ok(
		idx(events, 'end B wait-for-invite') < idx(events, 'start B accept-invite'),
	)
	assert.match(
		events[idx(events, 'start A onboarding')]!,
		/"DEVICE_NAME":"Phone A TEST"/,
	)
	assert.match(
		events[idx(events, 'start A send-invite')]!,
		/"PEER_NAME":"Phone B TEST"/,
	)
	const project = /"PROJECT_NAME":"(QA Project \d{6})"/.exec(
		events[idx(events, 'start A create-project')]!,
	)?.[1]
	assert.ok(project)
	assert.match(
		events[idx(events, 'start B accept-invite')]!,
		new RegExp(project),
	)
	assert.equal(steps.length, 6)
	assert.ok(steps.every((s) => s.ok))
})

test('invite: a failed onboarding stops before create-project', async () => {
	const events: string[] = []
	const a = fakePhone('A', events)
	const b = fakePhone('B', events, new Set(['onboarding']), { onboarding: 10 })
	const { ctx } = createContext(() => {})
	await assert.rejects(invite.run(ctx, [a, b], {}), (err: unknown) => {
		assert.ok(err instanceof StepFailed)
		assert.match(err.message, /onboarding on phone B/)
		return true
	})
	// A's onboarding still finished rather than being abandoned.
	assert.ok(idx(events, 'end A onboarding') >= 0)
	assert.equal(idx(events, 'start A create-project'), -1)
})

test("invite: A's send failing still lets B finish accepting", async () => {
	const events: string[] = []
	const a = fakePhone('A', events, new Set(['send-invite']))
	const b = fakePhone('B', events, undefined, { 'wait-for-invite': 10 })
	const { ctx, steps } = createContext(() => {})
	await assert.rejects(invite.run(ctx, [a, b], {}), /send-invite on phone A/)
	assert.ok(idx(events, 'end B accept-invite') >= 0)
	assert.deepEqual(
		steps.filter((s) => !s.ok).map((s) => `${s.phone} ${s.flow}`),
		['A send-invite'],
	)
})

test('invite: acceptDelay waits between seeing and joining', async () => {
	const events: string[] = []
	const a = fakePhone('A', events)
	const b = fakePhone('B', events)
	const { ctx, steps } = createContext(() => {})
	await invite.run(ctx, [a, b], { acceptDelay: 0.05 })
	const wait = steps.find((s) => s.flow === 'wait-for-invite')!
	const accept = steps.find((s) => s.flow === 'accept-invite')!
	assert.ok(accept.startedAt - (wait.startedAt + 1) >= 45)
})
