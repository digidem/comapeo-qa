import type { Scenario } from '../scenario.ts'
import { invite, type InviteOptions } from './invite.ts'

const CATEGORY_A = 'Tree'
const CATEGORY_B = 'Animal'

/** After the invite, A and B each add an observation, exchange, and each sees both. */
export const exchange: Scenario<InviteOptions> = {
	id: 'exchange',
	title: 'Exchange: A and B each add an observation and sync both ways',
	minutes: 6,
	phones: { min: 2, max: 2 },
	async run(ctx, phones, options) {
		const [a, b] = phones
		if (!a || !b) throw new Error('exchange needs two phones')
		await invite.run(ctx, phones, options)
		await ctx.parallel(
			async () => {
				await ctx.step(a, 'home')
				await ctx.step(a, 'create-observation', { CATEGORY: CATEGORY_A })
			},
			async () => {
				await ctx.step(b, 'home')
				await ctx.step(b, 'create-observation', { CATEGORY: CATEGORY_B })
			},
		)
		await ctx.parallel(
			() => ctx.step(a, 'exchange'),
			() => ctx.step(b, 'exchange'),
		)
		const check = { CATEGORY_1: CATEGORY_A, CATEGORY_2: CATEGORY_B }
		await ctx.parallel(
			...[a, b].map((p) => async () => {
				await ctx.step(p, 'home')
				await ctx.step(p, 'check-observations', check)
			}),
		)
	},
}
