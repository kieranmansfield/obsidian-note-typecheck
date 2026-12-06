import type {
	CheckOptions,
	Diagnostic,
	Frontmatter,
	Note,
	Registry,
	Severity,
	Strictness,
	TypeDef,
	ValueSpec,
} from './types'

export const IGNORE_KEY = 'type-ignore'

// Keys Obsidian itself uses; never "unknown" in any type.
const BUILTIN_KEYS = ['tags', 'tag', 'aliases', 'alias', 'cssclasses', 'cssclass', 'position']

const UNKNOWN_SEVERITY: Record<Strictness, Severity | null> = {
	strict: 'error',
	standard: 'hint',
	loose: null,
}

// ---------- values ----------

/** `fixed` is present only when a deterministic (safe) fix exists. */
export type ValueResult = { ok: true } | { ok: false; message: string; fixed?: unknown }

const OK: ValueResult = { ok: true }
const fail = (message: string, fixed?: unknown): ValueResult =>
	fixed === undefined ? { ok: false, message } : { ok: false, message, fixed }

const show = (v: unknown) => JSON.stringify(v)

/** Own-property read: frontmatter keys like `constructor` must not hit Object.prototype. */
const own = <T>(obj: Record<string, T>, key: string): T | undefined =>
	Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined

const NUMERIC = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/
const ISO_DATE =
	/^(\d{4})-(\d{2})-(\d{2})(?:T([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/
const WIKILINK = /^\[\[[^[\]]+\]\]$/

export function isEmpty(v: unknown): boolean {
	return (
		v === undefined ||
		v === null ||
		(typeof v === 'string' && v.trim() === '') ||
		(Array.isArray(v) && v.length === 0)
	)
}

/** Unquoted `[[Jane]]` in YAML parses as a nested list: `[['Jane']]`. One level of that is `['Jane']`. */
const unquotedLink = (v: unknown): string | null =>
	Array.isArray(v) && v.length === 1 && typeof v[0] === 'string' ? `[[${v[0]}]]` : null

function validDate(s: string): boolean {
	const m = ISO_DATE.exec(s)
	if (!m) return false
	const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
	const date = new Date(Date.UTC(y, mo - 1, d))
	return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d
}

/** Digits in the mantissa; doubles hold 15 exactly. */
function significantDigits(text: string): number {
	return text
		.trim()
		.replace(/^[+-]/, '')
		.replace(/[eE].*$/, '')
		.replace('.', '')
		.replace(/^0+/, '').length
}

function checkRange(n: number, spec: { min?: number; max?: number }): string | null {
	if (spec.min !== undefined && n < spec.min) return `${n} is below the minimum ${spec.min}.`
	if (spec.max !== undefined && n > spec.max) return `${n} is above the maximum ${spec.max}.`
	return null
}

export function checkValue(spec: ValueSpec, v: unknown): ValueResult {
	switch (spec.kind) {
		case 'string':
			if (typeof v === 'string') return OK
			if (typeof v === 'number' || typeof v === 'boolean') {
				return fail(`Expected text, got ${show(v)}.`, String(v))
			}
			return fail(`Expected text, got ${show(v)}.`)

		case 'number': {
			if (typeof v === 'number' && Number.isFinite(v)) {
				const range = checkRange(v, spec)
				return range ? fail(range) : OK
			}
			if (typeof v === 'string' && NUMERIC.test(v.trim())) {
				const n = Number(v.trim())
				if (!Number.isFinite(n) || significantDigits(v) > 15) {
					return fail(`Expected a number, got the text ${show(v)} (too large to convert exactly).`)
				}
				const range = checkRange(n, spec)
				return range ? fail(range) : fail(`Expected a number, got the text ${show(v)}.`, n)
			}
			return fail(`Expected a number, got ${show(v)}.`)
		}

		case 'boolean':
			if (typeof v === 'boolean') return OK
			if (typeof v === 'string' && /^(true|false)$/i.test(v.trim())) {
				return fail(
					`Expected true or false, got the text ${show(v)}.`,
					v.trim().toLowerCase() === 'true'
				)
			}
			return fail(`Expected true or false, got ${show(v)}.`)

		case 'date':
			if (typeof v === 'string' && validDate(v.trim())) {
				return v === v.trim() ? OK : fail(`Date has stray whitespace.`, v.trim())
			}
			// Other formats (12/03/2024) are locale-ambiguous: no safe fix.
			return fail(`Expected a date like 2024-03-12, got ${show(v)}.`)

		case 'enum': {
			if (typeof v === 'string' && spec.values.includes(v)) return OK
			const want = String(v).trim().toLowerCase()
			const match =
				typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
					? spec.values.filter((e) => e.toLowerCase() === want)
					: []
			const msg = `Expected one of ${spec.values.join(', ')}; got ${show(v)}.`
			return match.length === 1 ? fail(msg, match[0]) : fail(msg)
		}

		case 'link': {
			if (typeof v === 'string' && WIKILINK.test(v.trim())) {
				return v === v.trim() ? OK : fail('Link has stray whitespace.', v.trim())
			}
			const fixed = Array.isArray(v) && v.length === 1 ? unquotedLink(v[0]) : null
			if (fixed) return fail('Link must be quoted, or YAML reads it as a nested list.', fixed)
			return fail(`Expected a link like [[Note]], got ${show(v)}.`)
		}

		case 'list': {
			const wrapped = !Array.isArray(v)
			const items: unknown[] = wrapped ? [v] : (v as unknown[])
			const fixed: unknown[] = []
			let problem: string | null = null
			let fixable = true
			for (let i = 0; i < items.length; i++) {
				const item = items[i]
				const link = spec.of.kind === 'link' ? unquotedLink(item) : null
				const r = link ? fail('Link must be quoted.', link) : checkValue(spec.of, item)
				if (r.ok) {
					fixed.push(item)
					continue
				}
				problem = problem ?? (wrapped ? r.message : `Item ${i + 1}: ${r.message}`)
				if ('fixed' in r) fixed.push(r.fixed)
				else {
					fixable = false
					fixed.push(item)
				}
			}
			if (problem === null) return wrapped ? fail(`Expected a list, got ${show(v)}.`, fixed) : OK
			return fixable ? fail(problem, fixed) : fail(problem)
		}
	}
}

// ---------- notes ----------

/** The type whose folder is the longest prefix of `path`. */
export function inferType(path: string, registry: Registry): string | null {
	let best: TypeDef | null = null
	for (const type of Object.values(registry.types)) {
		if (!type.folder || !path.startsWith(type.folder + '/')) continue
		if (!best || type.folder.length > (best.folder ?? '').length) best = type
	}
	return best ? best.name : null
}

function ignoredFields(fm: Frontmatter): Set<string> | 'all' {
	const raw = fm[IGNORE_KEY]
	if (raw === true) return 'all'
	if (typeof raw === 'string') return new Set([raw])
	if (Array.isArray(raw)) return new Set(raw.filter((f): f is string => typeof f === 'string'))
	return new Set()
}

export function checkNote(note: Note, registry: Registry, options: CheckOptions): Diagnostic[] {
	const fm = note.frontmatter ?? {}
	const ignored = ignoredFields(fm)
	if (ignored === 'all') return []

	const { typeKey } = options
	const diags: Diagnostic[] = []
	const raw = fm[typeKey]

	// --- resolve the note's type ---
	if (isEmpty(raw)) {
		const inferred = inferType(note.path, registry)
		if (inferred) {
			diags.push({
				severity: 'warning',
				code: 'missing-type',
				field: typeKey,
				message: `No \`${typeKey}\`; the folder suggests \`${inferred}\`.`,
				fix: {
					tier: 'suggested',
					label: `Set ${typeKey} to ${inferred}`,
					patch: { set: { [typeKey]: inferred } },
				},
			})
		}
		// Untyped notes are otherwise out of scope.
		return diags
	}

	let name: string
	if (typeof raw === 'string') name = raw.trim()
	else if (Array.isArray(raw) && raw.length === 1 && typeof raw[0] === 'string')
		name = raw[0].trim()
	else {
		diags.push({
			severity: 'error',
			code: 'invalid-type',
			field: typeKey,
			message: `\`${typeKey}\` must be a single type name, got ${show(raw)}.`,
		})
		return diags
	}

	if (!own(registry.types, name)) {
		const ci = Object.keys(registry.types).filter((t) => t.toLowerCase() === name.toLowerCase())
		if (ci.length === 1) name = ci[0]
		else {
			diags.push({
				severity: 'error',
				code: 'unknown-type',
				field: typeKey,
				message: `Unknown type \`${name}\`.`,
			})
			return diags
		}
	}

	if (raw !== name) {
		diags.push({
			severity: 'warning',
			code: 'type-format',
			field: typeKey,
			message: `\`${typeKey}\` should be the plain name \`${name}\`, got ${show(raw)}.`,
			fix: {
				tier: 'safe',
				label: `Set ${typeKey} to ${name}`,
				patch: { set: { [typeKey]: name } },
			},
		})
	}

	const type = registry.types[name] // resolved above via own()
	const strictness = type.strictness ?? options.strictness
	const skip = (key: string) => ignored.has(key)

	// --- present keys ---
	for (const [key, value] of Object.entries(fm)) {
		if (key === typeKey || key === IGNORE_KEY || skip(key)) continue

		const canonical = own(type.aliases, key)
		if (canonical) {
			if (skip(canonical)) continue
			// Other non-empty names for the same field: canonical or sibling aliases.
			const rivals = [canonical, ...Object.keys(type.aliases)].filter(
				(k) => k !== key && (k === canonical || type.aliases[k] === canonical) && !isEmpty(fm[k])
			)
			if (isEmpty(value)) {
				diags.push({
					severity: 'warning',
					code: 'alias',
					field: key,
					message: `\`${key}\` is an empty old name for \`${canonical}\`.`,
					fix: { tier: 'safe', label: `Remove empty ${key}`, patch: { delete: [key] } },
				})
			} else if (rivals.length) {
				diags.push({
					severity: 'warning',
					code: 'alias-conflict',
					field: key,
					message: `\`${key}\` is an old name for \`${canonical}\`, and ${rivals.map((r) => `\`${r}\``).join(', ')} is also set.`,
				})
			} else {
				diags.push({
					severity: 'warning',
					code: 'alias',
					field: key,
					message: `\`${key}\` is an old name for \`${canonical}\`.`,
					fix: {
						tier: 'safe',
						label: `Rename ${key} to ${canonical}`,
						patch: { set: { [canonical]: value }, delete: [key] },
					},
				})
			}
			continue
		}

		const field = own(type.fields, key)
		if (!field) {
			if (BUILTIN_KEYS.includes(key)) continue
			const severity = UNKNOWN_SEVERITY[strictness]
			if (severity) {
				diags.push({
					severity,
					code: 'unknown-field',
					field: key,
					message: `\`${key}\` is not a field of \`${name}\`.`,
				})
			}
			continue
		}

		if (isEmpty(value)) continue // handled as missing below
		const r = checkValue(field.spec, value)
		if (r.ok) continue
		diags.push({
			severity: 'error',
			code: 'invalid-value',
			field: key,
			message: `\`${key}\`: ${r.message}`,
			fix:
				'fixed' in r
					? {
							tier: 'safe',
							label: `Set ${key} to ${show(r.fixed)}`,
							patch: { set: { [key]: r.fixed } },
						}
					: undefined,
		})
	}

	// --- missing required fields ---
	for (const [key, field] of Object.entries(type.fields)) {
		if (!field.required || skip(key) || !isEmpty(fm[key])) continue
		const viaAlias = Object.keys(type.aliases).some(
			(old) => type.aliases[old] === key && !isEmpty(fm[old])
		)
		if (viaAlias) continue
		diags.push({
			severity: 'error',
			code: 'missing-required',
			field: key,
			message: `Required field \`${key}\` is missing.`,
			fix:
				field.default !== undefined
					? {
							tier: 'suggested',
							label: `Set ${key} to ${show(field.default)}`,
							patch: { set: { [key]: field.default } },
						}
					: undefined,
		})
	}

	return diags
}
