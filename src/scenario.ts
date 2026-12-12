import { readFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'

import { StepFailed } from './errors.ts'
import type { FlowEnv, FlowResult, Phone } from './phone.ts'

export interface StepRecord extends FlowResult {
	phone: string
	flow: string
	startedAt: number
	/** Set when the step failed only because of this known app bug. */
	knownBug?: string
}

/** An app bug a scenario is expected to hit until it is fixed. */
export interface KnownBug {
	summary: string
	/** Matches Maestro's log when the failure is this bug and not another. */
	log: RegExp
}

interface Step {
	phone: Phone
	flow: string
	env?: FlowEnv
}

export type StepListener = (step: StepRecord) => void

export interface ScenarioContext {
	/** Run one flow on one phone; throws StepFailed if it fails. */
	step(phone: Phone, flow: string, env?: FlowEnv): Promise<void>
	/** Run branches together and wait for all of them, then throw if any failed. */
	parallel(...branches: Array<() => Promise<void>>): Promise<void>
	/** Like parallel, but record failures and go on; the run still fails. */
	carryOn(...branches: Array<() => Promise<void>>): Promise<void>
	/**
	 * Run steps together, of which exactly one should hit `bug`. That failure
	 * doesn't fail the run; any other does, and none is worth a warning.
	 */
	oneHitsKnownBug(bug: KnownBug, steps: Step[]): Promise<void>
	sleep(seconds: number): Promise<void>
	log(message: string): void
}

export interface Scenario<Options = Record<string, never>> {
	id: string
	title: string
	/** Something to know before choosing which phone is which. */
	note?: string
	phones: { min: number; max: number }
	run(ctx: ScenarioContext, phones: Phone[], options: Options): Promise<void>
}

export function createContext(
	onStep: StepListener,
	onLog: (message: string) => void = () => {},
	onStart: (phone: Phone, flow: string) => void = () => {},
	onWarning: (message: string) => void = () => {},
): {
	ctx: ScenarioContext
	steps: StepRecord[]
	/** Failures that carryOn() went past. */
	failures: string[]
} {
	const steps: StepRecord[] = []
	const carried: string[] = []
	const runStep = async ({ phone, flow, env }: Step): Promise<StepRecord> => {
		const startedAt = Date.now()
		onStart(phone, flow)
		const result = await phone.run(flow, env)
		return { ...result, phone: phone.label, flow, startedAt }
	}
	const finish = (record: StepRecord) => {
		steps.push(record)
		onStep(record)
	}
	const describe = (s: StepRecord) => `${s.flow} on phone ${s.phone}`
	const ctx: ScenarioContext = {
		async step(phone, flow, env) {
			const record = await runStep({ phone, flow, ...(env ? { env } : {}) })
			finish(record)
			if (!record.ok) throw stepFailed([describe(record)])
		},
		async carryOn(...branches) {
			try {
				await ctx.parallel(...branches)
			} catch (err) {
				const inner = failureLists.get(err as object)
				if (!inner) throw err
				carried.push(...inner)
			}
		},
		async oneHitsKnownBug(bug, group) {
			const failed: StepRecord[] = []
			await Promise.all(
				group.map(async (s) => {
					const record = await runStep(s)
					// Whether a failure is the known bug depends on the other steps.
					if (record.ok) finish(record)
					else failed.push(record)
				}),
			)
			const [only] = failed
			if (!only) {
				onWarning(
					`A known app bug did not happen this time; it may be fixed: ${bug.summary}`,
				)
				return
			}
			if (failed.length === 1 && bug.log.test(await readLog(only.log))) {
				finish({ ...only, knownBug: bug.summary })
				return
			}
			for (const record of failed) finish(record)
			throw stepFailed(failed.map(describe))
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
	return { ctx, steps, failures: carried }
}

const readLog = (file: string) => readFile(file, 'utf8').catch(() => '')

const failureLists = new WeakMap<object, string[]>()

function stepFailed(failures: string[]) {
	const err = new StepFailed({ failures })
	failureLists.set(err, failures)
	return err
}
