import { timestamp } from '../names.ts'
import type { Scenario } from '../scenario.ts'

export type InviteOptions = {
	/** Seconds B waits between seeing the invite and tapping Join. */
	acceptDelay?: number
}

/** A creates a project and invites B; B joins. */
export const invite: Scenario<InviteOptions> = {
	id: 'invite',
	title: 'Invite: A creates a project and invites B',
	minutes: 3,
	phones: { min: 2, max: 2 },
	async run(ctx, [a, b], { acceptDelay = 0 }) {
		if (!a || !b) throw new Error('invite needs two phones')
		const project = `QA Project ${timestamp(new Date(), false)}`
		ctx.log(`project: ${project}`)
		await ctx.parallel(
			() => ctx.step(a, 'onboarding', { DEVICE_NAME: a.name }),
			() => ctx.step(b, 'onboarding', { DEVICE_NAME: b.name }),
		)
		await ctx.step(a, 'create-project', { PROJECT_NAME: project })
		// B must be waiting before A sends.
		await ctx.parallel(
			async () => {
				// One flow unless a delay is asked for: starting a second one takes
				// about 20 s, close to the inviter's 30 s timeout.
				if (acceptDelay === 0)
					return ctx.step(b, 'join-invite', { PROJECT_NAME: project })
				await ctx.step(b, 'wait-for-invite', { PROJECT_NAME: project })
				await ctx.sleep(acceptDelay)
				await ctx.step(b, 'accept-invite', { PROJECT_NAME: project })
			},
			() => ctx.step(a, 'send-invite', { PEER_NAME: b.name }),
		)
	},
}
