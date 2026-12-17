import assert from 'node:assert/strict'
import { test } from 'node:test'

import { runScenario } from '../src/run.ts'
import { parseIps } from '../src/simulator.ts'
import type { ToolId } from '../src/tools/manifest.ts'

const UDID = '00000000-1111-2222-3333-444444444444'

// Cut down from a report macOS 27 wrote for CoMapeo on an iOS 26.5 simulator.
const IPS = `{"app_name":"CoMapeoRC","bundleID":"app.comapeo.rc","bug_type":"309"}
{
  "pid" : 8009,
  "captureTime" : "2026-12-17 00:57:09.7770 +0000",
  "procPath" : "/Users/x/Library/Developer/CoreSimulator/Devices/${UDID}/data/Containers/Bundle/Application/CoMapeoRC.app/CoMapeoRC",
  "exception" : {"type":"EXC_CRASH","signal":"SIGABRT"}
}
`

test('parseIps reads a crash of the app on that simulator only', () => {
	assert.deepEqual(parseIps(IPS, 'app.comapeo.rc', UDID), {
		at: Date.UTC(2026, 11, 17, 0, 57, 9, 777) / 1000,
		kind: 'native',
		process: 'app.comapeo.rc',
		pid: 8009,
		summary: 'EXC_CRASH SIGABRT',
	})
	assert.equal(parseIps(IPS, 'app.comapeo', UDID), undefined)
	assert.equal(
		parseIps(IPS, 'app.comapeo.rc', UDID.replace('0', '9')),
		undefined,
	)
	assert.equal(parseIps('not a report', 'app.comapeo.rc', UDID), undefined)
})

test('a scenario that picks a map file refuses simulators before starting', async () => {
	const tool = (id: ToolId) => ({
		id,
		version: '1',
		source: 'override' as const,
		path: 'comapeo-qa-test-nothing',
	})
	await assert.rejects(
		runScenario({
			scenario: 'map',
			serials: [UDID, UDID],
			appId: 'app.comapeo.rc',
			outRoot: 'comapeo-qa-test-nothing',
			onEvent: () => {},
			tools: {
				adb: tool('adb'),
				java: tool('java'),
				maestro: tool('maestro'),
			},
		}),
		/only works on Android/,
	)
})
