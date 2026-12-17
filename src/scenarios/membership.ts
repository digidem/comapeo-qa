import { timestamp } from '../names.ts'
import type { Scenario } from '../scenario.ts'

/** B declines A's invite, accepts a second one, and is then removed by A. */
export const membership: Scenario = {
	id: 'membership',
	title: 'Membership: B declines, then joins, and A removes B',
	minutes: 6,
	phones: { min: 2, max: 2 },
	async run(ctx, [a, b]) {
		if (!a || !b) throw new Error('membership needs two phones')
		const project = `QA Project ${timestamp(new Date(), false)}`
		ctx.log(`project: ${project}`)
		await ctx.parallel(
			() => ctx.step(a, 'onboarding', { DEVICE_NAME: a.name }),
			() => ctx.step(b, 'onboarding', { DEVICE_NAME: b.name }),
		)
		await ctx.step(a, 'create-project', { PROJECT_NAME: project })
		await ctx.parallel(
			() => ctx.step(b, 'decline-invite', { PROJECT_NAME: project }),
			() =>
				ctx.step(a, 'send-invite', {
					PEER_NAME: b.name,
					OUTCOME: 'Invitation Declined',
				}),
		)
		await ctx.step(a, 'home')
		await ctx.step(a, 'open-invite')
		await ctx.parallel(
			() => ctx.step(b, 'join-invite', { PROJECT_NAME: project }),
			() => ctx.step(a, 'send-invite', { PEER_NAME: b.name }),
		)
		await ctx.step(a, 'home')
		await ctx.step(a, 'open-team')
		await ctx.parallel(
			() => ctx.step(b, 'wait-for-removal', { PROJECT_NAME: project }),
			() => ctx.step(a, 'remove-member', { MEMBER: b.name }),
		)
	},
}
