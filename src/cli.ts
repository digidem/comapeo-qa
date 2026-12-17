#!/usr/bin/env node
import { Command, InvalidArgumentError } from '@commander-js/extra-typings'

import { killAll } from './platform.ts'
import { runScenario, scenarios } from './run.ts'
import { checkComputer } from './wizard/check-computer.ts'
import { wizard } from './wizard/index.ts'

const interactive = () => !!process.stdin.isTTY && !!process.stdout.isTTY

function seconds(value: string): number {
	const n = Number(value)
	if (!Number.isFinite(n) || n < 0)
		throw new InvalidArgumentError('Expected a number of seconds.')
	return n
}

const program = new Command()
	.name('comapeo-qa')
	.description(
		"Run CoMapeo mobile's multi-phone scenarios on Android phones and iOS simulators",
	)
	// The wizard's own --out must not swallow the subcommands' --out.
	.enablePositionalOptions()

const IGNORE_INSTALLED =
	"use only comapeo-qa's own copies of adb, Java and Maestro (and ADB/MAESTRO)"

program
	.option('--out <dir>', 'folder for run artifacts', 'comapeo-qa-runs')
	.option('--ignore-installed', IGNORE_INSTALLED)
	.action(async (opts) => {
		if (!interactive()) {
			console.error(
				'The guided mode needs a terminal. For scripts and CI use `comapeo-qa run <scenario> --phones … --app-id …`; see `comapeo-qa --help`.',
			)
			process.exitCode = 2
			return
		}
		const ok = await wizard({
			outRoot: opts.out,
			ignoreInstalled: opts.ignoreInstalled ?? false,
		})
		process.exitCode = ok ? 0 : 1
	})

program
	.command('prepare')
	.description('Find adb, Java and Maestro, downloading any that are missing')
	.option('--ignore-installed', IGNORE_INSTALLED)
	.action(async (opts) => {
		const ok = await checkComputer({
			download: true,
			interactive: interactive(),
			ignoreInstalled: opts.ignoreInstalled ?? false,
		})
		process.exitCode = ok ? 0 : 1
	})

program
	.command('doctor')
	.description('Report which tools are ready, without downloading')
	.option('--ignore-installed', IGNORE_INSTALLED)
	.action(async (opts) => {
		const ok = await checkComputer({
			download: false,
			interactive: interactive(),
			ignoreInstalled: opts.ignoreInstalled ?? false,
		})
		process.exitCode = ok ? 0 : 1
	})

program
	.command('run')
	.description('Run a scenario without prompts (for the lab and CI)')
	.argument('<scenario>', `one of: ${Object.keys(scenarios).join(', ')}`)
	.requiredOption(
		'--phones <serials>',
		'adb serials, or UDIDs of booted iOS simulators, comma-separated, in role order (A, B, …)',
	)
	.requiredOption('--app-id <id>', 'app id to test, e.g. com.comapeo.rc')
	.option(
		'--allow-clear-data',
		'confirm clearing app data for a production app id',
	)
	.option('--out <dir>', 'folder for run artifacts', 'comapeo-qa-runs')
	.option('--flows <dir>', 'folder of Maestro flows (default: bundled)')
	.option('--ignore-installed', IGNORE_INSTALLED)
	.option(
		'--accept-delay <seconds>',
		'invite, exchange, map: wait before tapping Join',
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
			ignoreInstalled: opts.ignoreInstalled ?? false,
			scenarioOptions:
				opts.acceptDelay === undefined ? {} : { acceptDelay: opts.acceptDelay },
		})
		process.exitCode = result.ok ? 0 : 1
	})

// Maestro and the crash readers run in their own process groups, so nothing
// else stops them: closing the terminal (SIGHUP) included.
process.on('exit', killAll)
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
	process.once(signal, () => process.exit(130))

try {
	await program.parseAsync()
} catch (err) {
	killAll()
	console.error(err instanceof Error ? err.message : err)
	process.exitCode = 2
}
