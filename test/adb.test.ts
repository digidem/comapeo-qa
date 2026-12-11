import assert from 'node:assert/strict'
import { test } from 'node:test'

import { parseDevices, parseVersionName } from '../src/adb.ts'

test('parseDevices reads states and models', () => {
	const out = [
		'* daemon started successfully',
		'List of devices attached',
		'TEST0001AAA            device usb:2-1 product:a14 model:SM_A145R device:a14m transport_id:25',
		'TEST0002BBB            unauthorized usb:1-1 transport_id:23',
		'emulator-5554          offline',
		'',
	].join('\r\n')
	assert.deepEqual(parseDevices(out), [
		{
			serial: 'TEST0001AAA',
			state: 'device',
			product: 'a14',
			model: 'SM_A145R',
			transport: 'usb:2-1',
		},
		{ serial: 'TEST0002BBB', state: 'unauthorized', transport: 'usb:1-1' },
		{ serial: 'emulator-5554', state: 'offline' },
	])
})

test('parseDevices with nothing attached', () => {
	assert.deepEqual(parseDevices('List of devices attached\n\n'), [])
})

test('parseVersionName', () => {
	assert.equal(
		parseVersionName('  versionCode=1402 minSdk=24\n    versionName=14.2.0\n'),
		'14.2.0',
	)
	assert.equal(parseVersionName('Unable to find package: com.x\n'), undefined)
})
