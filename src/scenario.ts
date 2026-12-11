import { setTimeout as sleep } from 'node:timers/promises'

import { StepFailed } from './errors.ts'
import type { FlowEnv, FlowResult, Phone } from './phone.ts'

export interface StepRecord extends FlowResult {
	phone: string
	flow: string
	startedAt: number
}

export type StepListener = (step: StepRecord) => void

export interface ScenarioContext {
	/** Run one flow on one phone; throws StepFailed if it fails. */
	step(phone: Phone, flow: string, env?: FlowEnv): Promise<void>
	/** Run branches together and wait for all of them, then throw if any failed. */
	parallel(...branches: Array<() => Promise<void>>): Promise<void>
	sleep(seconds: number): Promise<void>
	log(message: string): void
}

export interface Scenario<Options = Record<string, never>> {
	id: string
	title: string
	phones: { min: number; max: number }
	run(ctx: ScenarioContext, phones: Phone[], options: Options): Promise<void>
}

export function createContext(
	onStep: StepListener,
	onLog: (message: string) => void = () => {},
	onStart: (phone: Phone, flow: string) => void = () => {},
): { ctx: ScenarioContext; steps: StepRecord[] } {
	const steps: StepRecord[] = []
	const ctx: ScenarioContext = {
		async step(phone, flow, env) {
			const startedAt = Date.now()
			onStart(phone, flow)
			const result = await phone.run(flow, env)
			const record = { ...result, phone: phone.label, flow, startedAt }
			steps.push(record)
			onStep(record)
			if (!result.ok) throw stepFailed([`${flow} on phone ${phone.label}`])
		},
		async parallel(...branches) {
			const results = await Promise.allSettled(branches.map((b) => b()))
			const failures: string[] = []
			for (const r of results) {
				if (r.status === 'fulfilled') continue
				const inner = failureLists.get(r.reason as object)
				if (!inner) throw r.reason
				failures.push(...inner)
			}
			if (failures.length) throw stepFailed(failures)
		},
		async sleep(seconds) {
			if (seconds > 0) await sleep(seconds * 1000)
		},
		log: onLog,
	}
	return { ctx, steps }
}

const failureLists = new WeakMap<object, string[]>()

function stepFailed(failures: string[]) {
	const err = new StepFailed({ failures })
	failureLists.set(err, failures)
	return err
}
