import { deviceName, timestamp } from '../names.ts'
import type { Phone } from '../phone.ts'
import type { Scenario, ScenarioContext } from '../scenario.ts'
import { IMPORT_NOTE, importMap, shareMap } from './map.ts'

interface Team {
	ctx: ScenarioContext
	a: Phone
	b: Phone
	c: Phone
	project: string
}

type Stage = (team: Team) => Promise<unknown>

/** Back to the map screen on each phone; also restarts a stopped app. */
const home = (ctx: ScenarioContext, ...phones: Phone[]) =>
	ctx.parallel(...phones.map((p) => () => ctx.step(p, 'home')))

const exchange = (ctx: ScenarioContext, ...phones: Phone[]) =>
	ctx.parallel(...phones.map((p) => () => ctx.step(p, 'exchange')))

/** A invites B as coordinator, B invites C; every Team screen lists all three. */
const setup: Stage = async ({ ctx, a, b, c, project }) => {
	const all = [a, b, c]
	// The inviter is on the invite screen. Joining is one flow because two take
	// the Moto close to the inviter's 30 s timeout.
	const invite = (from: Phone, to: Phone, role: string) =>
		ctx.parallel(
			() => ctx.step(to, 'join-invite', { PROJECT_NAME: project }),
			() =>
				ctx.step(from, 'send-invite', {
					PEER_NAME: to.name,
					ROLE: role,
				}),
		)

	ctx.log(`project: ${project}`)
	await ctx.parallel(
		...all.map((p) => () => ctx.step(p, 'onboarding', { DEVICE_NAME: p.name })),
	)
	await ctx.step(a, 'create-project', { PROJECT_NAME: project })
	await invite(a, b, 'Coordinator')
	await home(ctx, a, b)
	await ctx.step(b, 'open-invite')
	await invite(b, c, 'Participant')
	// A learns of C only through B, so A's list is the second-hop check.
	await ctx.parallel(
		...all.map((p) => async () => {
			await ctx.step(p, 'home')
			await ctx.step(p, 'open-team')
			await ctx.step(p, 'check-team', {
				MEMBER_1: a.name,
				MEMBER_2: b.name,
				MEMBER_3: c.name,
			})
		}),
	)
	await home(ctx, ...all)
}

/** A's data reaches C through B; then all three exchange at once. */
const sync: Stage = async ({ ctx, a, b, c }) => {
	const check = async (p: Phone, ...categories: string[]) => {
		await ctx.step(p, 'home')
		await ctx.step(
			p,
			'check-observations',
			Object.fromEntries(categories.map((v, i) => [`CATEGORY_${i + 1}`, v])),
		)
	}

	await c.stopApp()
	await ctx.step(a, 'create-observation', { CATEGORY: 'Tree' })
	await exchange(ctx, a, b)
	await check(b, 'Tree')
	await a.stopApp()
	await ctx.step(c, 'home')
	await exchange(ctx, b, c)
	await check(c, 'Tree')

	await home(ctx, a, b)
	await ctx.parallel(
		() => ctx.step(a, 'create-observation', { CATEGORY: 'Animal' }),
		() => ctx.step(b, 'create-observation', { CATEGORY: 'Plant' }),
		() => ctx.step(c, 'create-observation', { CATEGORY: 'Fungi' }),
	)
	await exchange(ctx, a, b, c)
	await ctx.parallel(
		...[a, b, c].map((p) => () => check(p, 'Tree', 'Animal', 'Plant', 'Fungi')),
	)
}

/** A imports a map and sends it to B, who forwards it to C. */
const map: Stage = async ({ ctx, a, b, c }) => {
	await ctx.parallel(
		() => importMap(ctx, a),
		() => home(ctx, b, c),
	)
	await shareMap(ctx, a, b)
	await ctx.step(b, 'home')
	await shareMap(ctx, b, c)
}

/** A and B, both coordinators, invite C at once; C joins, and both list it. */
const competingInvites = async ({ ctx, a, b, c }: Team): Promise<string> => {
	// Onboarding again makes C a new device; its old identity stays a member.
	const newName = deviceName(c.label)
	await ctx.parallel(
		() => ctx.step(c, 'onboarding', { DEVICE_NAME: newName }),
		...[a, b].map((p) => async () => {
			await ctx.step(p, 'home')
			await ctx.step(p, 'open-invite')
		}),
	)
	// C accepts whichever invite it shows first. The other inviter's screen
	// isn't checked: the app leaves it waiting (a known bug), though C has joined.
	await ctx.parallel(
		() => ctx.step(c, 'join-invite'),
		...[a, b].map(
			(p) => () =>
				ctx.step(p, 'send-invite', {
					PEER_NAME: newName,
					OUTCOME: '(Accepted!|Waiting for Device to Accept Invite)',
				}),
		),
	)
	await ctx.parallel(
		() => ctx.step(c, 'home'),
		...[a, b].map((p) => async () => {
			await ctx.step(p, 'home')
			await ctx.step(p, 'open-team')
			await ctx.step(p, 'check-team', { MEMBER_1: newName })
			await ctx.step(p, 'home')
		}),
	)
	return newName
}

/** A and B, both with a custom map, offer it to C at once; C takes A's only. */
const competingMaps: Stage = async (team) => {
	const { ctx, a, b, c } = team
	const newName = await competingInvites(team)
	await ctx.parallel(
		async () => {
			await ctx.step(c, 'receive-map', { SENDER_NAME: a.name })
			await ctx.step(c, 'receive-map', {
				SENDER_NAME: b.name,
				DECISION: 'Decline',
			})
		},
		() => ctx.step(a, 'send-map', { PEER_NAME: newName }),
		async () => {
			// C must get A's offer first; this makes it very likely, not certain.
			await ctx.sleep(25)
			await ctx.step(b, 'send-map', {
				PEER_NAME: newName,
				OUTCOME: 'Map declined.',
				SEND_TIMEOUT: '240000',
			})
		},
	)
}

function threePhones(
	info: Pick<Scenario, 'id' | 'title' | 'minutes' | 'note' | 'androidOnly'>,
	...stages: Stage[]
): Scenario {
	return {
		...info,
		phones: { min: 3, max: 3 },
		async run(ctx, [a, b, c]) {
			if (!a || !b || !c) throw new Error(`${info.id} needs three phones`)
			const project = `QA Project ${timestamp(new Date(), false)}`
			for (const stage of stages) await stage({ ctx, a, b, c, project })
		},
	}
}

export const threePhoneSync = threePhones(
	{
		id: 'three-phone-sync',
		title: 'Three-phone sync: data reaches C through B, then all sync at once',
		minutes: 15,
	},
	setup,
	sync,
)

export const threePhoneInvites = threePhones(
	{
		id: 'three-phone-invites',
		title: 'Three-phone invites: B invites C, then A and B both invite C again',
		minutes: 9,
	},
	setup,
	competingInvites,
)

export const threePhoneMap = threePhones(
	{
		id: 'three-phone-map',
		title: 'Three-phone map: A sends a map to B, who passes it on to C',
		minutes: 13,
		note: IMPORT_NOTE,
		androidOnly: true,
	},
	setup,
	map,
)

export const threePhone = threePhones(
	{
		id: 'three-phone',
		title: 'All three-phone tests: invites, sync, maps, competing invites',
		minutes: 25,
		note: IMPORT_NOTE,
		androidOnly: true,
	},
	setup,
	sync,
	map,
	competingMaps,
)
