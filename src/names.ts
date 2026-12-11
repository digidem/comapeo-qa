import { randomInt } from 'node:crypto'

const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'

export function roleLabel(index: number): string {
	return String.fromCharCode(65 + index)
}

/** Onboarding name, new each run so a fresh install never repeats an old identity. */
export function deviceName(label: string, random = randomInt): string {
	let suffix = ''
	for (let i = 0; i < 4; i++) suffix += LETTERS[random(LETTERS.length)]
	return `Phone ${label} ${suffix}`
}

export function timestamp(date: Date, withDate = true): string {
	const p = (n: number) => String(n).padStart(2, '0')
	const time = `${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`
	if (!withDate) return time
	return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${time}`
}
