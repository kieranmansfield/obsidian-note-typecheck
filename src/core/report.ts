import type { Diagnostic, Severity } from './types'

export interface NoteResult {
	path: string
	diagnostics: Diagnostic[]
}

const ORDER: Severity[] = ['error', 'warning', 'hint']

export function countBySeverity(results: NoteResult[]): Record<Severity, number> {
	const counts: Record<Severity, number> = { error: 0, warning: 0, hint: 0 }
	for (const r of results) for (const d of r.diagnostics) counts[d.severity]++
	return counts
}

const linkTo = (path: string) => `[[${path.replace(/\.md$/, '')}]]`

/** Markdown body for the "Check vault" report note. */
export function renderReport(
	results: NoteResult[],
	schemaErrors: string[],
	checked: number
): string {
	const counts = countBySeverity(results)
	const lines: string[] = [
		'# Typecheck report',
		'',
		`Checked ${checked} notes: ${counts.error} errors, ${counts.warning} warnings, ${counts.hint} hints.`,
		'',
	]

	if (schemaErrors.length) {
		lines.push('## Schema problems', '', ...schemaErrors.map((e) => `- ${e}`), '')
	}

	const withProblems = results
		.filter((r) => r.diagnostics.length)
		.sort((a, b) => a.path.localeCompare(b.path))
	if (!withProblems.length) {
		lines.push('No problems found.')
		return lines.join('\n') + '\n'
	}

	lines.push('## Notes', '')
	for (const r of withProblems) {
		lines.push(`### ${linkTo(r.path)}`, '')
		const sorted = [...r.diagnostics].sort(
			(a, b) => ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity)
		)
		for (const d of sorted) {
			const fix = d.fix ? ` _(fix, ${d.fix.tier}: ${d.fix.label})_` : ''
			// Escape `[[` so messages never create real links from the report note.
			const text = `${d.message}${fix}`.replace(/\[\[/g, '\\[\\[')
			lines.push(`- **${d.severity}** ${text}`)
		}
		lines.push('')
	}
	return lines.join('\n')
}
