// Pinned so every tester runs the same tools and an offline check needs no
// lookup. Sources, checked 2026-12-11:
// - platform-tools: https://dl.google.com/android/repository/repository2-3.xml
//   (stable channel; it lists sha1 only, which matched before these sha256s
//   were taken)
// - Java: https://api.adoptium.net/v3/assets/latest/17/hotspot?image_type=jre
// - Maestro: GitHub release asset digests, mobile-dev-inc/Maestro

export type ToolId = 'adb' | 'java' | 'maestro'

export interface Archive {
	url: string
	sha256: string
	size: number
}

export interface ToolSpec {
	id: ToolId
	name: string
	/** Why the tester needs it, in plain words. */
	purpose: string
	version: string
	/** Oldest version accepted when the tool is already installed. */
	minVersion: string
	archives: Partial<Record<string, Archive>>
}

const temurin = (file: string) =>
	`https://github.com/adoptium/temurin17-binaries/releases/download/jdk-17.0.21.1%2B2/${file}`

export const tools: Record<ToolId, ToolSpec> = {
	adb: {
		id: 'adb',
		name: 'Android platform-tools (adb)',
		purpose: 'talks to the phones over USB',
		version: '37.0.3',
		minVersion: '34.0.0',
		archives: {
			'darwin-arm64': {
				url: 'https://dl.google.com/android/repository/platform-tools_r37.0.3-darwin.zip',
				sha256:
					'df21339b9371fef9b19264404338dc686f59a88a1dce634b963da344909001d6',
				size: 16597626,
			},
			'darwin-x64': {
				url: 'https://dl.google.com/android/repository/platform-tools_r37.0.3-darwin.zip',
				sha256:
					'df21339b9371fef9b19264404338dc686f59a88a1dce634b963da344909001d6',
				size: 16597626,
			},
			'win32-x64': {
				url: 'https://dl.google.com/android/repository/platform-tools_r37.0.3-win.zip',
				sha256:
					'89d108360a3bf2924d3bea837239edaccc22fd6ff5befd3787c4348a9fe4f09d',
				size: 8188601,
			},
			'linux-x64': {
				url: 'https://dl.google.com/android/repository/platform-tools_r37.0.3-linux.zip',
				sha256:
					'214548146cadb2ca3508143d8a1d4be4c59de5bb837253e3ede89ed74cf450d1',
				size: 9571024,
			},
		},
	},
	java: {
		id: 'java',
		name: 'Java runtime',
		purpose: 'Maestro runs on Java',
		version: '17.0.21.1+2',
		minVersion: '17',
		archives: {
			'darwin-arm64': {
				url: temurin('OpenJDK17U-jre_aarch64_mac_hotspot_17.0.21.1_2.tar.gz'),
				sha256:
					'398046289ca1acef2d3800d74c55a31f08b2fee32a17ee7c1c4e4ad7489f8311',
				size: 42828495,
			},
			'darwin-x64': {
				url: temurin('OpenJDK17U-jre_x64_mac_hotspot_17.0.21.1_2.tar.gz'),
				sha256:
					'5b92ba9954ca63470e896cb50acd17c94dc95d03208803617d04dc53ea2c845b',
				size: 37728126,
			},
			'win32-x64': {
				url: temurin('OpenJDK17U-jre_x64_windows_hotspot_17.0.21.1_2.zip'),
				sha256:
					'739d8f2fd286dc2736d55cc8c9260980baefd275ad48cda242335bb0f08e0795',
				size: 43874958,
			},
			'linux-x64': {
				url: temurin('OpenJDK17U-jre_x64_linux_hotspot_17.0.21.1_2.tar.gz'),
				sha256:
					'5a092a0bc21de4c3d855480edd7945be9cfe157b38cdb84dac280511893bb009',
				size: 46737725,
			},
		},
	},
	maestro: {
		id: 'maestro',
		name: 'Maestro',
		purpose: 'taps through the app on each phone',
		// The flows have only run on 2.11.0; upgrade as a deliberate step.
		version: '2.11.0',
		minVersion: '2.11.0',
		archives: Object.fromEntries(
			['darwin-arm64', 'darwin-x64', 'win32-x64', 'linux-x64'].map((k) => [
				k,
				{
					url: 'https://github.com/mobile-dev-inc/Maestro/releases/download/cli-2.11.0/maestro.zip',
					sha256:
						'5384593cb4e7a106489e75a821d157dd43f4e438df6bc308b72e82c685e1283a',
					size: 314886578,
				},
			]),
		),
	},
}
