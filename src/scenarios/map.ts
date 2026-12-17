import { fileURLToPath } from 'node:url'

import type { Phone } from '../phone.ts'
import type { Scenario, ScenarioContext } from '../scenario.ts'
import { invite, type InviteOptions } from './invite.ts'

const MAP_FILE = 'lab-map.smp'

export const IMPORT_NOTE =
	"Phone A picks a map file in Android's file picker. Only the Samsung A14's picker has been checked, so make it Phone A if you have one."

/** From any screen, import the test map as the phone's custom map; ends on the map screen. */
export async function importMap(ctx: ScenarioContext, phone: Phone) {
	await phone.addToDownloads(
		fileURLToPath(import.meta.resolve('@comapeo/fallback-smp')),
		MAP_FILE,
	)
	await ctx.step(phone, 'home')
	await ctx.step(phone, 'import-map', { MAP_FILE })
	await ctx.step(phone, 'home')
}

/** Both phones are on the map screen; `to` accepts and ends with the map in use. */
export async function shareMap(ctx: ScenarioContext, from: Phone, to: Phone) {
	await ctx.parallel(
		() => ctx.step(to, 'receive-map', { SENDER_NAME: from.name }),
		() => ctx.step(from, 'send-map', { PEER_NAME: to.name }),
	)
	await ctx.step(to, 'home')
	await ctx.step(to, 'check-map')
}

/** After the invite, A imports a map and shares it with B. */
export const map: Scenario<InviteOptions> = {
	id: 'map',
	title: 'Map: A imports a map and shares it with B',
	minutes: 6,
	note: IMPORT_NOTE,
	androidOnly: true,
	phones: { min: 2, max: 2 },
	async run(ctx, phones, options) {
		const [a, b] = phones
		if (!a || !b) throw new Error('map needs two phones')
		await invite.run(ctx, phones, options)
		await ctx.parallel(
			() => importMap(ctx, a),
			() => ctx.step(b, 'home'),
		)
		await shareMap(ctx, a, b)
	},
}
