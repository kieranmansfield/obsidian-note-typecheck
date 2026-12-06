/**
 * Glob syntax: `*` (within one folder), `**` (any depth), `?` (one char).
 * A glob also matches everything inside a matched folder, so `Archive` and
 * `Archive/**` are the same.
 */
export function globToRegExp(glob: string): RegExp {
	const g = glob.trim().replace(/^\/+|\/+$/g, '')
	let re = ''
	for (let i = 0; i < g.length; i++) {
		const c = g[i]
		if (c === '*' && g[i + 1] === '*') {
			const slash = g[i + 2] === '/'
			re += slash ? '(?:.*/)?' : '.*'
			i += slash ? 2 : 1
		} else if (c === '*') re += '[^/]*'
		else if (c === '?') re += '[^/]'
		else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&')
	}
	return new RegExp(`^${re}(?:/.*)?$`)
}

/** Dot-folders and dot-files (vault copies, tool folders) are always ignored. */
export function isIgnored(path: string, globs: string[]): boolean {
	if (path.split('/').some((part) => part.startsWith('.'))) return true
	return globs.some((g) => g.trim() !== '' && globToRegExp(g).test(path))
}
