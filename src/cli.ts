#!/usr/bin/env node
import { Command, InvalidArgumentError } from '@commander-js/extra-typings'

import { killAll } from './platform.ts'
import { runScenario, scenarios } from './run.ts'

function seconds(value: string): number {
	const n = Number(value)
	if (!Number.isFinite(n) || n < 0)
		throw new InvalidArgumentError('Expected a number of seconds.')
	return n
}

const program = new Command()
	.name('comapeo-qa')
	.description("Run CoMapeo mobile's multi-phone scenarios on Android phones")

program
	.command('run')
	.description('Run a scenario without prompts (for the lab and CI)')
	.argument('<scenario>', `one of: ${Object.keys(scenarios).join(', ')}`)
	.requiredOption(
		'--phones <serials>',
		'adb serials, comma-separated, in role order (A, B, …)',
	)
	.requiredOption('--app-id <id>', 'app id to test, e.g. com.comapeo.rc')
	.option(
		'--allow-clear-data',
		'confirm clearing app data for a production app id',
	)
	.option('--out <dir>', 'folder for run artifacts', 'comapeo-qa-runs')
	.option('--flows <dir>', 'folder of Maestro flows (default: bundled)')
	.option(
		'--accept-delay <seconds>',
		'invite: wait before tapping Join',
		seconds,
	)
	.action(async (scenario, opts) => {
		const result = await runScenario({
			scenario,
			serials: opts.phones
				.split(',')
				.map((s) => s.trim())
				.filter(Boolean),
			appId: opts.appId,
			allowClearData: opts.allowClearData ?? false,
			outRoot: opts.out,
			...(opts.flows ? { flowsDir: opts.flows } : {}),
			...(process.env.MAESTRO ? { maestroPath: process.env.MAESTRO } : {}),
			...(process.env.ADB ? { adbPath: process.env.ADB } : {}),
			scenarioOptions:
				opts.acceptDelay === undefined ? {} : { acceptDelay: opts.acceptDelay },
		})
		process.exitCode = result.ok ? 0 : 1
	})

for (const signal of ['SIGINT', 'SIGTERM'] as const)
	process.once(signal, () => {
		killAll()
		process.exit(130)
	})

try {
	await program.parseAsync()
} catch (err) {
	killAll()
	console.error(err instanceof Error ? err.message : err)
	process.exitCode = 2
}
