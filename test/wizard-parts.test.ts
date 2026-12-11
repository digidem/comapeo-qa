import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { parseManifest, readApk } from '../src/apk.ts'
import { explainInstall } from '../src/builds.ts'
import { parseCrashes } from '../src/crash.ts'
import { ScrubLeak } from '../src/errors.ts'
import { parseFacts, phoneProblems, subnetOf } from '../src/phones.ts'
import { droppedPath } from '../src/platform.ts'
import { Scrubber } from '../src/scrub.ts'
import { atLeast } from '../src/version.ts'
import { zip } from '../src/zip.ts'

/** A minimal binary AndroidManifest.xml: UTF-16 string pool, resource map, <manifest>. */
function axml(attrs: {
	package: string
	versionName: string
	versionCode: number
}) {
	const strings = [
		'versionCode',
		'versionName',
		'package',
		'manifest',
		attrs.package,
		attrs.versionName,
	]
	const encoded = strings.map((s) => {
		const b = Buffer.alloc(2 + s.length * 2 + 2)
		b.writeUInt16LE(s.length, 0)
		b.write(s, 2, 'utf16le')
		return b
	})
	const offsets = Buffer.alloc(strings.length * 4)
	let o = 0
	encoded.forEach((e, i) => {
		offsets.writeUInt32LE(o, i * 4)
		o += e.length
	})
	const data = Buffer.concat(encoded)
	const padded = Buffer.concat([
		data,
		Buffer.alloc((4 - (data.length % 4)) % 4),
	])
	const poolHeader = Buffer.alloc(28)
	poolHeader.writeUInt16LE(0x0001, 0)
	poolHeader.writeUInt16LE(28, 2)
	poolHeader.writeUInt32LE(28 + offsets.length + padded.length, 4)
	poolHeader.writeUInt32LE(strings.length, 8)
	poolHeader.writeUInt32LE(28 + offsets.length, 20)
	const pool = Buffer.concat([poolHeader, offsets, padded])

	const resMap = Buffer.alloc(8 + 8)
	resMap.writeUInt16LE(0x0180, 0)
	resMap.writeUInt16LE(8, 2)
	resMap.writeUInt32LE(16, 4)
	resMap.writeUInt32LE(0x0101021b, 8)
	resMap.writeUInt32LE(0x0101021c, 12)

	const attr = (name: number, raw: number, type: number, value: number) => {
		const a = Buffer.alloc(20)
		a.writeUInt32LE(0xffffffff, 0)
		a.writeUInt32LE(name, 4)
		a.writeInt32LE(raw, 8)
		a.writeUInt16LE(8, 12)
		a.writeUInt8(type, 15)
		a.writeUInt32LE(value, 16)
		return a
	}
	const attrsBuf = Buffer.concat([
		attr(0, -1, 0x10, attrs.versionCode),
		attr(1, 5, 0x03, 5),
		attr(2, 4, 0x03, 4),
	])
	const el = Buffer.alloc(36)
	el.writeUInt16LE(0x0102, 0)
	el.writeUInt16LE(16, 2)
	el.writeUInt32LE(36 + attrsBuf.length, 4)
	el.writeUInt32LE(0xffffffff, 16) // ns
	el.writeUInt32LE(3, 20) // name: manifest
	el.writeUInt16LE(20, 24) // attributeStart
	el.writeUInt16LE(20, 26) // attributeSize
	el.writeUInt16LE(3, 28) // attributeCount
	const body = Buffer.concat([pool, resMap, el, attrsBuf])
	const head = Buffer.alloc(8)
	head.writeUInt16LE(0x0003, 0)
	head.writeUInt16LE(8, 2)
	head.writeUInt32LE(8 + body.length, 4)
	return Buffer.concat([head, body])
}

test('reads app id and version from a binary manifest', () => {
	assert.deepEqual(
		parseManifest(
			axml({
				package: 'com.example.app',
				versionName: '15.0-rc+abc1234',
				versionCode: 7,
			}),
		),
		{
			appId: 'com.example.app',
			versionName: '15.0-rc+abc1234',
			versionCode: 7,
		},
	)
})

test('readApk finds the manifest inside a zip', async () => {
	const dir = await mkdtemp(path.join(tmpdir(), 'comapeo-qa-apk-'))
	const file = path.join(dir, 'app.apk')
	await writeFile(
		file,
		zip([
			{ name: 'classes.dex', data: Buffer.alloc(100) },
			{
				name: 'AndroidManifest.xml',
				data: axml({
					package: 'com.example',
					versionName: '14.2',
					versionCode: 49,
				}),
			},
		]),
	)
	assert.deepEqual(await readApk(file), {
		appId: 'com.example',
		versionName: '14.2',
		versionCode: 49,
	})
})

test(
	'zip output opens with unzip',
	{ skip: process.platform === 'win32' },
	async () => {
		const dir = await mkdtemp(path.join(tmpdir(), 'comapeo-qa-zip-'))
		const file = path.join(dir, 'x.zip')
		const text = 'hello '.repeat(100)
		await writeFile(
			file,
			zip([
				{ name: 'logs/a.txt', data: Buffer.from(text) },
				{ name: 'b.bin', data: Buffer.from([1, 2, 3]) },
			]),
		)
		assert.equal(
			execFileSync('unzip', ['-p', file, 'logs/a.txt'], { encoding: 'utf8' }),
			text,
		)
		execFileSync('unzip', ['-tq', file])
	},
)

test('app versions with build suffixes compare by their numbers', () => {
	assert.ok(atLeast('15.0-rc+e589b36', '14.2'))
	assert.ok(atLeast('14.2', '14.2'))
	assert.ok(!atLeast('14.1', '14.2'))
	assert.ok(!atLeast('13.0', '14.2'))
	assert.ok(atLeast('17.0.21.1+2', '17'))
})

// Lines as `logcat -d -b crash -v epoch` prints them after `am crash` (Android 14).
const javaCrash = [
	'--------- beginning of crash',
	'         1797001408.196  4852  4852 E AndroidRuntime: FATAL EXCEPTION: main',
	'         1797001408.196  4852  4852 E AndroidRuntime: Process: com.example:Core, PID: 4852',
	'         1797001408.196  4852  4852 E AndroidRuntime: android.app.RemoteServiceException: shell-induced crash',
	'         1797001408.196  4852  4852 E AndroidRuntime: 	at android.os.Looper.loop(Looper.java:319)',
].join('\n')

test('finds a Java crash of the app or its subprocesses', () => {
	const [c, ...rest] = parseCrashes(javaCrash, 'com.example', 1797001400)
	assert.equal(rest.length, 0)
	assert.equal(c?.kind, 'java')
	assert.equal(c?.process, 'com.example:Core')
	assert.equal(c?.at, 1797001408.196)
	assert.match(c?.summary ?? '', /shell-induced crash/)
})

test('ignores crashes before the run and of other apps', () => {
	assert.equal(parseCrashes(javaCrash, 'com.example', 1797001500).length, 0)
	assert.equal(parseCrashes(javaCrash, 'com.other', 0).length, 0)
	assert.equal(parseCrashes(javaCrash, 'com.exampl', 0).length, 0)
})

test('finds a native crash once', () => {
	const log = [
		'  1797001500.100  9930  9930 F libc    : Fatal signal 11 (SIGSEGV), code 1 (SEGV_MAPERR), fault addr 0x0 in tid 9930 (com.example), pid 9930 (com.example)',
		'  1797001500.300 10001 10001 F DEBUG   : pid: 9930, tid: 9930, name: com.example  >>> com.example <<<',
	].join('\n')
	const crashes = parseCrashes(log, 'com.example', 0)
	assert.equal(crashes.length, 1)
	assert.equal(crashes[0]?.kind, 'native')
	assert.equal(
		crashes[0]?.summary,
		'Fatal signal 11 (SIGSEGV), code 1 (SEGV_MAPERR), fault addr 0x0',
	)
})

const shellParts = (o: Partial<Record<number, string>>) =>
	Array.from({ length: 11 }, (_, i) => o[i] ?? '')

test('reads phone facts', () => {
	const f = parseFacts(
		'TEST0001AAA',
		shellParts({
			0: 'samsung',
			1: 'SM-X100',
			2: '14',
			3: '',
			4: 'en-GB',
			5: 'Current Battery Service state:\n  level: 42\n  scale: 100',
			6: '2',
			7: 'User "Owner" (id=0) (current): trusted=0, deviceLocked=0',
			8: '    inet 192.168.1.23/24 brd 192.168.1.255 scope global wlan0',
			9: "Sam's Phone",
			10: 'SM-X100',
		}),
	)
	assert.equal(f.locale, 'en-GB')
	assert.equal(f.battery, 42)
	assert.equal(f.stayOn, true)
	assert.equal(f.locked, false)
	assert.deepEqual(f.wifi, {
		ip: '192.168.1.23',
		prefix: 24,
		subnet: '192.168.1.0/24',
	})
	assert.deepEqual(f.ownerNames, ["Sam's Phone"])
})

test('phone problems: lock, language, network', () => {
	const base = parseFacts(
		'TEST0001AAA',
		shellParts({
			1: 'X',
			3: 'en-US',
			8: 'inet 192.168.1.2/24',
			7: 'deviceLocked=0',
		}),
	)
	const other = {
		...base,
		serial: 'TEST0002BBB',
		wifi: {
			ip: '192.168.2.2',
			prefix: 24,
			subnet: subnetOf('192.168.2.2', 24),
		},
	}
	assert.deepEqual(
		phoneProblems([base, { ...base, serial: 'TEST0002BBB' }]),
		[],
	)
	const problems = phoneProblems([
		{ ...base, locked: true, locale: 'es-ES' },
		other,
	])
	const blocking = problems
		.filter((p) => p.blocking)
		.map((p) => `${p.serial} ${p.message.split(' ').slice(0, 4).join(' ')}`)
	assert.deepEqual(blocking, [
		'TEST0001AAA is locked with a',
		'TEST0001AAA has its language set',
		'TEST0001AAA is on a different',
		'TEST0002BBB is on a different',
	])
	assert.equal(subnetOf('10.1.2.3', 16), '10.1.0.0/16')
})

test('scrubs collected values and backstops addresses', () => {
	const s = new Scrubber([
		{ value: 'TEST0001AAA', replacement: '<Phone A>' },
		{ value: "Sam's Phone", replacement: '<Phone A name>' },
		{ value: 'Sam', replacement: '<user>' },
		{ value: '192.168.1.23', replacement: '<Phone A IP>' },
	])
	const out = s.text(
		"Running on TEST0001AAA (Sam's Phone) at 192.168.1.23, peer 10.0.0.9, mac aa:bb:cc:dd:ee:ff, v6 fe80::1c2b:3d4e, at 14:29:36 with Java 17.0.21.1",
	)
	assert.equal(
		out,
		'Running on <Phone A> (<Phone A name>) at <Phone A IP>, peer <IP address>, mac <MAC address>, v6 <IP address>, at 14:29:36 with Java 17.0.21.1',
	)
	s.assertClean('out', out)
	assert.throws(() => s.assertClean('raw', 'TEST0001AAA'), ScrubLeak)
	assert.throws(() => s.assertClean('raw', 'peer 10.0.0.9'), ScrubLeak)
})

test('install failures are explained without suggesting an automatic uninstall', () => {
	assert.match(
		explainInstall('Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: ...]'),
		/signed differently/,
	)
	assert.match(
		explainInstall('Failure [INSTALL_FAILED_VERSION_DOWNGRADE]'),
		/newer version/,
	)
	assert.equal(
		explainInstall('Failure [INSTALL_FAILED_OTHER_THING]'),
		'Android said INSTALL_FAILED_OTHER_THING.',
	)
})

test('a dragged-in path loses its shell quoting', () => {
	assert.equal(droppedPath(" '/tmp/my app.apk' "), '/tmp/my app.apk')
	assert.equal(
		droppedPath('"C:\\Users\\qa\\my app.apk"'),
		'C:\\Users\\qa\\my app.apk',
	)
	if (process.platform === 'win32') {
		assert.equal(
			droppedPath('C:\\Users\\qa\\app.apk'),
			'C:\\Users\\qa\\app.apk',
		)
	} else {
		assert.equal(droppedPath('/tmp/my\\ app.apk'), '/tmp/my app.apk')
	}
})
