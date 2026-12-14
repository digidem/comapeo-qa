import { readdir, readFile, writeFile } from 'node:fs/promises'
import { homedir, hostname, userInfo } from 'node:os'
import path from 'node:path'

import { describeFlow } from './flow-names.ts'
import type { RunResult } from './run.ts'
import { type Secret, Scrubber } from './scrub.ts'
import { zip, type ZipEntry } from './zip.ts'

/** Everything in a run that identifies a person, a phone or a network. */
function secretsOf(r: RunResult): Secret[] {
	const secrets: Secret[] = []
	for (const p of r.phones) {
		secrets.push({ value: p.serial, replacement: `<Phone ${p.label}>` })
		secrets.push({ value: p.name, replacement: `Phone ${p.label}` })
		for (const n of p.ownerNames)
			secrets.push({ value: n, replacement: `<Phone ${p.label} name>` })
		if (p.ip)
			secrets.push({ value: p.ip, replacement: `<Phone ${p.label} IP>` })
	}
	secrets.push({ value: homedir(), replacement: '~' })
	secrets.push({ value: hostname(), replacement: '<computer>' })
	const user = userInfo().username
	// Short user names are too likely to be ordinary words in logs.
	if (user.length >= 4) secrets.push({ value: user, replacement: '<user>' })
	return secrets
}

/**
 * Write report.html and a zip for attaching to issues, both scrubbed. The
 * run folder itself is left as it is: run.json and Maestro's logs hold serials.
 */
export async function writeReport(
	r: RunResult,
): Promise<{ html: string; zip: string }> {
	const scrub = new Scrubber(secretsOf(r))
	const entries: ZipEntry[] = []
	const text = (name: string, content: string) =>
		entries.push({ name, data: Buffer.from(scrub.text(content)) })

	const screenshots = new Map<number, Buffer>()
	for (const [i, s] of r.steps.entries())
		if (s.screenshot) {
			const png = await readFile(s.screenshot).catch(() => undefined)
			if (png) {
				screenshots.set(i, png)
				entries.push({
					name: `screenshots/${i + 1}-${s.phone}-${s.flow}.png`,
					data: png,
				})
			}
		}
	// Scrub before the images go in: a short name could match inside base64.
	const html = scrub.text(renderHtml(r, new Set(screenshots.keys())))
	text('report.html', html)
	text('run.json', JSON.stringify({ ...r, report: undefined }, null, 2))
	for (const f of await readdir(r.outDir)) {
		if (f.endsWith('.log'))
			text(`logs/${f}`, await readFile(path.join(r.outDir, f), 'utf8'))
		else if (f.endsWith('-crash.txt')) {
			// Only the tested app's records: the buffer holds every app's crashes.
			const label = f.slice(0, -'-crash.txt'.length)
			const pids = new Set(
				r.crashes.filter((c) => c.phone === label).map((c) => c.pid),
			)
			const lines = (await readFile(path.join(r.outDir, f), 'utf8'))
				.split('\n')
				.filter((l) => pids.has(Number(/^\s*\d+\.\d+\s+(\d+)/.exec(l)?.[1])))
			if (lines.length) text(`crash/${f}`, lines.join('\n'))
		}
	}

	for (const e of entries) {
		scrub.assertClean(`${e.name} (name)`, e.name)
		if (!e.name.endsWith('.png')) scrub.assertClean(e.name, e.data.toString())
	}

	const htmlPath = path.join(r.outDir, 'report.html')
	await writeFile(htmlPath, withImages(html, screenshots))
	const stamp = path.basename(r.outDir)
	const zipPath = path.join(r.outDir, `comapeo-qa-${stamp}.zip`)
	await writeFile(zipPath, zip(entries))
	return { html: htmlPath, zip: zipPath }
}

const SHOT = '@@screenshot:'

function withImages(html: string, screenshots: Map<number, Buffer>): string {
	return html.replace(
		/@@screenshot:(\d+)@@/g,
		(_, i: string) =>
			`data:image/png;base64,${screenshots.get(Number(i))?.toString('base64') ?? ''}`,
	)
}

const esc = (s: string) =>
	s.replace(
		/[&<>"']/g,
		(c) =>
			({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
				c
			] as string,
	)

const secs = (ms: number) => `${Math.round(ms / 1000)} s`

function renderHtml(r: RunResult, shots: Set<number>): string {
	const total = Date.parse(r.finished) - Date.parse(r.started)
	const phones = r.phones
		.map(
			(p) =>
				`<tr><td>Phone ${esc(p.label)}</td><td>${esc(p.manufacturer)} ${esc(p.model)}</td><td>Android ${esc(p.android)}</td><td>${esc(r.appId)} ${esc(p.appVersion)}</td></tr>`,
		)
		.join('\n')
	const steps = r.steps
		.map((s, i) => {
			return `<tr class="${s.ok ? 'ok' : s.knownBug ? 'known noted' : 'fail'}"><td>Phone ${esc(s.phone)}</td><td>${esc(describeFlow(s.flow))} <small>(${esc(s.flow)})</small></td><td>${s.ok ? 'passed' : s.knownBug ? 'known app bug' : s.timedOut ? 'timed out' : 'failed'}</td><td>${secs(s.durationMs)}</td></tr>${
				s.knownBug
					? `\n<tr class="known"><td></td><td colspan="3">${esc(s.knownBug)}</td></tr>`
					: ''
			}${
				shots.has(i)
					? `\n<tr><td colspan="4"><img alt="Phone ${esc(s.phone)} when ${esc(s.flow)} failed" src="${SHOT}${i}@@"></td></tr>`
					: ''
			}`
		})
		.join('\n')
	const crashes = r.crashes.length
		? `<h2>App crashes</h2><ul>${r.crashes
				.map(
					(c) =>
						`<li>Phone ${esc(c.phone)}: ${esc(c.process)} crashed at ${new Date(c.at * 1000).toISOString()} (${c.kind}): <code>${esc(c.summary)}</code></li>`,
				)
				.join('')}</ul>`
		: ''
	const warnings = r.warnings
		.map((w) => `<p class="warn">${esc(w)}</p>`)
		.join('')
	const tools = Object.values(r.tools)
		.map((t) => `${esc(t.id)} ${esc(t.version)}`)
		.join(', ')
	return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>CoMapeo QA: ${esc(r.title)}: ${r.ok ? 'passed' : 'failed'}</title>
<style>
body { font: 15px/1.4 system-ui, sans-serif; max-width: 60rem; margin: 2rem auto; padding: 0 1rem; color: #222 }
table { border-collapse: collapse; margin: 1rem 0 }
td { border-bottom: 1px solid #ddd; padding: .3rem .8rem .3rem 0; vertical-align: top }
tr.fail td { color: #a00 }
tr.known td { color: #850 }
tr.noted td { border-bottom: 0 }
img { max-height: 32rem; border: 1px solid #ccc }
.result { font-size: 1.3rem; font-weight: bold }
.warn { background: #fff3cd; padding: .5rem }
small { color: #777 }
</style>
</head>
<body>
<h1>${esc(r.title)}</h1>
<p class="result">${r.ok ? 'Passed' : 'Failed'}${r.steps.some((s) => s.knownBug) ? ', with a known app bug,' : ''} in ${secs(total)}</p>
<p>${esc(r.started)} to ${esc(r.finished)}</p>
${warnings}
${r.failures.map((f) => `<p>${esc(f)}</p>`).join('')}
<h2>Phones</h2>
<table>${phones}</table>
<h2>Steps</h2>
<table>${steps}</table>
${crashes}
<p><small>Tools: ${tools}. Serials, addresses and phone names are replaced by labels. Screenshots are included as taken.</small></p>
</body>
</html>
`
}
