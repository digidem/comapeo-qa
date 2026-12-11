import { createErrorClassesByName } from 'custom-error-creator'

export const {
	StepFailed,
	UnknownScenario,
	WrongPhoneCount,
	PhoneNotReady,
	ClearDataNotAllowed,
	CommandFailed,
	DownloadFailed,
	ToolsMissing,
	ApkUnreadable,
	ScrubLeak,
	InstallFailed,
} = createErrorClassesByName([
	{
		code: 'STEP_FAILED',
		message: (p: { failures: string[] }) =>
			`Step failed: ${p.failures.join(', ')}`,
	},
	{ code: 'UNKNOWN_SCENARIO', message: 'Unknown scenario "{id}"' },
	{
		code: 'WRONG_PHONE_COUNT',
		message: 'Scenario "{id}" needs {need} phones, got {got}',
	},
	{ code: 'PHONE_NOT_READY', message: 'Phone {serial} is not ready: {reason}' },
	{
		code: 'CLEAR_DATA_NOT_ALLOWED',
		message:
			'{appId} may be a real install: running clears its data. Pass --allow-clear-data to confirm.',
	},
	{
		code: 'COMMAND_FAILED',
		message: '{command} exited with {exitCode}: {output}',
	},
	{ code: 'DOWNLOAD_FAILED', message: 'Download of {url} failed: {reason}' },
	{
		code: 'TOOLS_MISSING',
		message:
			'Missing tools ({tools}). Run `comapeo-qa prepare` to download them.',
	},
	{
		code: 'SCRUB_LEAK',
		message:
			'{name} still holds a serial, address or device name after scrubbing; the report was not written',
	},
	{ code: 'INSTALL_FAILED', message: 'Install failed: {reason}' },
	{ code: 'APK_UNREADABLE', message: "Can't read {file} as an APK: {reason}" },
])
