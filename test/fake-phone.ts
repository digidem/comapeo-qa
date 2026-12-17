import { setTimeout as sleep } from 'node:timers/promises'

import type { FlowEnv, FlowResult, Phone } from '../src/phone.ts'

/** Records what it's asked to do; flows in `fail` fail, with `logs` as their log. */
export function fakePhone(
	label: string,
	events: string[],
	fail: Set<string> = new Set(),
	delays: Record<string, number> = {},
	logs: Record<string, string> = {},
): Phone {
	return {
		serial: `TEST-${label}`,
		label,
		name: `Phone ${label} TEST`,
		async run(flow: string, env: FlowEnv = {}): Promise<FlowResult> {
			events.push(`start ${label} ${flow} ${JSON.stringify(env)}`)
			await sleep(delays[flow] ?? 1)
			events.push(`end ${label} ${flow}`)
			return {
				ok: !fail.has(flow),
				durationMs: 1,
				log: logs[flow] ?? `${label}-${flow}.log`,
			}
		},
		async stopApp() {
			events.push(`stop ${label}`)
		},
		async addToDownloads(_file, name) {
			events.push(`push ${label} ${name}`)
		},
	}
}
