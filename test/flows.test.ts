import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'

import { defaultFlowsDir, scenarios } from '../src/run.ts'
import { createContext } from '../src/scenario.ts'
import { fakePhone } from './fake-phone.ts'

for (const scenario of Object.values(scenarios))
	test(`${scenario.id}: every step is a flow that takes the values it's given`, async () => {
		const files = new Set(await readdir(defaultFlowsDir))
		const events: string[] = []
		const { ctx, steps } = createContext(() => {})
		ctx.sleep = async () => {}
		const phones = ['A', 'B', 'C']
			.slice(0, scenario.phones.max)
			.map((l) => fakePhone(l, events))
		await scenario.run(ctx, phones, {})
		assert.ok(steps.length > 0)
		for (const e of events) {
			const [, flow, env] = /^start \w (\S+) (.*)$/.exec(e) ?? []
			if (!flow || !env) continue
			assert.ok(files.has(`${flow}.yaml`), `${flow}.yaml exists`)
			const yaml = await readFile(
				path.join(defaultFlowsDir, `${flow}.yaml`),
				'utf8',
			)
			for (const name of Object.keys(JSON.parse(env) as object))
				assert.ok(yaml.includes(name), `${flow}.yaml uses ${name}`)
		}
	})
