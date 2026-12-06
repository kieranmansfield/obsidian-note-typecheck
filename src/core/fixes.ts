import { checkNote } from './check'
import type { CheckOptions, Fix, Frontmatter, Patch, Registry } from './types'

export function applyPatch(fm: Frontmatter, patch: Patch): void {
	for (const [key, value] of Object.entries(patch.set ?? {})) fm[key] = value
	for (const key of patch.delete ?? []) delete fm[key]
	if (patch.addTags) fm.tags = [...new Set([...tagList(fm.tags), ...patch.addTags])]
}

const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/

/** `text` with `lines` inserted just below the frontmatter, set off by blank lines. */
export function insertBody(text: string, lines: string[]): string {
	const head = FRONTMATTER.exec(text)?.[0] ?? ''
	const rest = text.slice(head.length).replace(/^(?:[ \t]*\r?\n)+/, '')
	const block = lines.join('\n') + (rest ? '\n\n' + rest : '\n')
	if (!head) return block
	return (head.endsWith('\n') ? head : head + '\n') + '\n' + block
}

const tagList = (tags: unknown): unknown[] =>
	Array.isArray(tags) ? tags : typeof tags === 'string' && tags.trim() ? [tags] : []

// ponytail: fixed pass cap. One pass can unlock another (alias rename, then the
// renamed value gets coerced); 5 is far above any real chain.
const MAX_PASSES = 5

/**
 * Apply every safe fix to `fm` in place, re-checking until none remain.
 * Pass a copy for a dry run. Returns the fixes applied, in order.
 */
export function fixSafe(
	path: string,
	fm: Frontmatter,
	registry: Registry,
	options: CheckOptions
): Fix[] {
	const applied: Fix[] = []
	for (let pass = 0; pass < MAX_PASSES; pass++) {
		const fixes = checkNote({ path, frontmatter: fm }, registry, options)
			.map((d) => d.fix)
			.filter((f): f is Fix => f?.tier === 'safe')
		if (!fixes.length) break
		for (const fix of fixes) applyPatch(fm, fix.patch)
		applied.push(...fixes)
	}
	return applied
}
