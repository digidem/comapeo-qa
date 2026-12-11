/**
 * Compare dotted versions numerically; Java's "1.8.0_402" counts as 8 and
 * a suffix such as "-rc+e589b36" is ignored.
 */
export function atLeast(version: string, min: string): boolean {
	const parts = (v: string) => {
		const nums = v
			.replace(/[-+].*$/, '')
			.split(/[._]/)
			.map((n) => Number.parseInt(n, 10) || 0)
		return nums[0] === 1 && nums.length > 1 ? nums.slice(1) : nums
	}
	const a = parts(version)
	const b = parts(min)
	for (let i = 0; i < Math.max(a.length, b.length); i++) {
		const x = a[i] ?? 0
		const y = b[i] ?? 0
		if (x !== y) return x > y
	}
	return true
}
