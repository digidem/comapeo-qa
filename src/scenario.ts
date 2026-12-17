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
	/** Something to know before choosing which phone is which. */
	note?: string
	/** Typical duration, shown when choosing a scenario. */
	minutes: number
	phones: { min: number; max: number }
	/** Picks a file on a phone, which only the Android flows can do. */
	androidOnly?: boolean
	run(ctx: ScenarioContext, phones: Phone[], options: Options): Promise<void>
}

export const describeStep = (s: StepRecord) => `${s.flow} on phone ${s.phone}`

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
			if (!record.ok) throw new StepFailed({ step: describeStep(record) })
		},
		async parallel(...branches) {
			const results = await Promise.allSettled(branches.map((b) => b()))
			const errors = results.flatMap((r) =>
				r.status === 'rejected' ? [r.reason as unknown] : [],
			)
			// Failed steps are in `steps`; anything else is a fault in the tool.
			const worst = errors.find((e) => !(e instanceof StepFailed)) ?? errors[0]
			if (worst) throw worst
		},
		async sleep(seconds) {
			if (seconds > 0) await sleep(seconds * 1000)
		},
		log: onLog,
	}
	return { ctx, steps }
}
