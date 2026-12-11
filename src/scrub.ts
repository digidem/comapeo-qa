import { ScrubLeak } from './errors.ts'

export interface Secret {
	value: string
	replacement: string
}

// Backstops for addresses that weren't collected: private IPv4 ranges, MACs
// and IPv6. Public-looking dotted numbers are left alone, since version
// strings such as 17.0.21.1 look the same.
const PRIVATE_IPV4 =
	/\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01])|169\.254)\.\d{1,3}\.\d{1,3}\b/g
const MAC = /\b[0-9a-f]{2}(?::[0-9a-f]{2}){5}\b/gi
// Full form, or compressed with "::"; looser patterns eat clock times.
const IPV6 =
	/\b(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}\b|\b[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*)?\b/gi

export class Scrubber {
	readonly #secrets: Secret[]
	readonly #labels: string[]

	constructor(secrets: Secret[]) {
		// Longest first, so "Sam's Pixel" goes before "Sam".
		this.#secrets = secrets
			.filter((s) => s.value.length >= 3)
			.sort((a, b) => b.value.length - a.value.length)
		this.#labels = [...new Set(secrets.map((s) => s.replacement))].sort(
			(a, b) => b.length - a.length,
		)
	}

	text(input: string): string {
		let out = input
		for (const { value, replacement } of this.#secrets)
			out = out.split(value).join(replacement)
		return out
			.replace(PRIVATE_IPV4, '<IP address>')
			.replace(MAC, '<MAC address>')
			.replace(IPV6, '<IP address>')
	}

	/** Throws ScrubLeak if any secret survives in what's about to be shared. */
	assertClean(name: string, raw: string): void {
		// A label may itself contain a secret ("<user>" for a user named "user").
		let content = raw
		for (const label of this.#labels) content = content.split(label).join('')
		for (const { value } of this.#secrets)
			if (content.includes(value)) throw new ScrubLeak({ name })
		for (const re of [PRIVATE_IPV4, MAC])
			if (new RegExp(re.source, re.flags.replace('g', '')).test(content))
				throw new ScrubLeak({ name })
	}
}
