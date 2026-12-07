// `when` on an object: the property values a note needs for the object to apply.
import type { Frontmatter } from './types'

/** `[[Lore/Star Wars (Franchise)#Films|SW]]` -> `star wars (franchise)`: what a value names. */
export function conditionValue(v: unknown): string {
	const text = String(v)
		.trim()
		.replace(/^\[\[([\s\S]*)\]\]$/, '$1')
	const target = text.split('|')[0].split('#')[0]
	return target
		.slice(target.lastIndexOf('/') + 1)
		.trim()
		.toLowerCase()
}

/** Every listed property has (or contains) one of its values. */
export function matchesWhen(fm: Frontmatter, when: Record<string, string[]>): boolean {
	return Object.entries(when).every(([key, wanted]) => {
		const raw = fm[key]
		if (raw === undefined || raw === null) return false
		const values = (Array.isArray(raw) ? raw : [raw]) as unknown[]
		return values.some((v) => wanted.includes(conditionValue(v)))
	})
}
