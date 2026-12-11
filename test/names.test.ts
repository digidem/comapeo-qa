import assert from 'node:assert/strict'
import { test } from 'node:test'

import { deviceName, roleLabel, timestamp } from '../src/names.ts'

test('roleLabel', () => {
	assert.deepEqual([0, 1, 2].map(roleLabel), ['A', 'B', 'C'])
})

test('deviceName has label and four letters', () => {
	assert.match(deviceName('B'), /^Phone B [A-Z]{4}$/)
	assert.equal(
		deviceName('A', () => 0),
		'Phone A AAAA',
	)
})

test('timestamp', () => {
	const d = new Date(2026, 11, 11, 9, 5, 7)
	assert.equal(timestamp(d), '20261211-090507')
	assert.equal(timestamp(d, false), '090507')
})
