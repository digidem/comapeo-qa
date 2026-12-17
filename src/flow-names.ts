const phrases: Record<string, string> = {
	onboarding: 'setting up the app',
	'create-project': 'creating a project',
	'wait-for-invite': 'waiting for the invite',
	'accept-invite': 'accepting the invite',
	'send-invite': 'sending the invite',
	'open-invite': 'opening the invite screen',
	'join-invite': 'joining the project',
	'decline-invite': 'declining the invite',
	'remove-member': 'removing the other phone',
	'wait-for-removal': 'waiting to be removed',
	'create-observation': 'adding an observation',
	exchange: 'exchanging data',
	'check-observations': 'checking observations',
	'check-team': 'checking the team list',
	'open-team': 'opening the team screen',
	'import-map': 'importing a map',
	'send-map': 'sharing the map',
	'receive-map': 'waiting for the map',
	'receive-map-accept': 'accepting the map',
	'check-map': 'checking the map',
	home: 'going to the home screen',
}

/** A flow in plain words, for testers: "accepting the invite". */
export function describeFlow(flow: string): string {
	return phrases[flow] ?? flow.replaceAll('-', ' ')
}
