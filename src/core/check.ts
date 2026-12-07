import type {
	CheckOptions,
	Diagnostic,
	FieldDef,
	InvalidTag,
	Fix,
	Frontmatter,
	Note,
	PropertyDef,
	Registry,
	Severity,
	Strictness,
	TypeDef,
	ValueSpec,
} from './types'
import { matchesWhen } from './when'

const IGNORE_KEY = 'type-ignore'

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

function isEmpty(v: unknown): boolean {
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

/**
 * A list where one value is expected. A list of one is unwrapped (and its item fixed, if
 * that is safe); null when the value is not such a list.
 */
function checkSingle(spec: ValueSpec, v: unknown): ValueResult | null {
	if (spec.kind === 'list' || !Array.isArray(v)) return null
	// Unquoted [[A]] parses as [['A']]: the link check handles that.
	if (spec.kind === 'link' && v.length === 1 && unquotedLink(v[0])) return null
	const items = [...new Set(v)] // [a, a] is one value
	if (items.length !== 1) return fail(`Expected a single value, got a list of ${items.length}.`)
	const msg = `Expected a single value, got a list: ${show(v)}.`
	const inner = checkValue(spec, items[0])
	if (inner.ok) return fail(msg, items[0])
	return 'fixed' in inner ? fail(msg, inner.fixed) : fail(`${msg} ${inner.message}`)
}

// ponytail: the schema's own regexes run unguarded; a catastrophic pattern stalls Check vault.
// Cap pattern length or time it if that ever bites.
const PATTERNS = new Map<string, RegExp>()
function wholeMatch(pattern: string, text: string): boolean {
	let re = PATTERNS.get(pattern)
	if (!re) PATTERNS.set(pattern, (re = new RegExp(`^(?:${pattern})$`)))
	return re.test(text)
}

function checkString(spec: { pattern?: string }, v: unknown): ValueResult {
	const coerce = typeof v === 'number' || typeof v === 'boolean'
	if (typeof v !== 'string' && !coerce) return fail(`Expected text, got ${show(v)}.`)
	const text = String(v)
	if (!spec.pattern || wholeMatch(spec.pattern, text)) {
		return coerce ? fail(`Expected text, got ${show(v)}.`, text) : OK
	}
	const msg = `${show(v)} doesn't match the pattern ${spec.pattern}.`
	const trimmed = text.trim()
	return trimmed !== text && wholeMatch(spec.pattern, trimmed) ? fail(msg, trimmed) : fail(msg)
}

function checkNumber(spec: { min?: number; max?: number }, v: unknown): ValueResult {
	if (typeof v === 'number' && Number.isFinite(v)) {
		const range = checkRange(v, spec)
		return range ? fail(range) : OK
	}
	if (typeof v !== 'string' || !NUMERIC.test(v.trim())) {
		return fail(`Expected a number, got ${show(v)}.`)
	}
	const n = Number(v.trim())
	if (!Number.isFinite(n) || significantDigits(v) > 15) {
		return fail(`Expected a number, got the text ${show(v)} (too large to convert exactly).`)
	}
	const range = checkRange(n, spec)
	return range ? fail(range) : fail(`Expected a number, got the text ${show(v)}.`, n)
}

function checkBoolean(v: unknown): ValueResult {
	if (typeof v === 'boolean') return OK
	if (typeof v === 'string' && /^(true|false)$/i.test(v.trim())) {
		return fail(
			`Expected true or false, got the text ${show(v)}.`,
			v.trim().toLowerCase() === 'true'
		)
	}
	return fail(`Expected true or false, got ${show(v)}.`)
}

function checkDate(v: unknown): ValueResult {
	if (typeof v === 'string' && validDate(v.trim())) {
		return v === v.trim() ? OK : fail(`Date has stray whitespace.`, v.trim())
	}
	// Other formats (12/03/2024) are locale-ambiguous: no safe fix.
	return fail(`Expected a date like 2024-03-12, got ${show(v)}.`)
}

function checkEnum(values: string[], v: unknown): ValueResult {
	if (typeof v === 'string' && values.includes(v)) return OK
	const want = String(v).trim().toLowerCase()
	const scalar = typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
	const match = scalar ? values.filter((e) => e.toLowerCase() === want) : []
	const msg = `Expected one of ${values.join(', ')}; got ${show(v)}.`
	return match.length === 1 ? fail(msg, match[0]) : fail(msg)
}

function checkLink(v: unknown): ValueResult {
	if (typeof v === 'string' && WIKILINK.test(v.trim())) {
		return v === v.trim() ? OK : fail('Link has stray whitespace.', v.trim())
	}
	const fixed = Array.isArray(v) && v.length === 1 ? unquotedLink(v[0]) : null
	if (fixed) return fail('Link must be quoted, or YAML reads it as a nested list.', fixed)
	return fail(`Expected a link like [[Note]], got ${show(v)}.`)
}

function checkList(of: ValueSpec, v: unknown): ValueResult {
	const wrapped = !Array.isArray(v)
	const items: unknown[] = wrapped ? [v] : (v as unknown[])
	const fixed: unknown[] = []
	let problem: string | null = null
	let fixable = true
	items.forEach((item, i) => {
		const link = of.kind === 'link' ? unquotedLink(item) : null
		const r = link ? fail('Link must be quoted.', link) : checkValue(of, item)
		if (r.ok) return void fixed.push(item)
		problem = problem ?? (wrapped ? r.message : `Item ${i + 1}: ${r.message}`)
		fixable = fixable && 'fixed' in r
		fixed.push('fixed' in r ? r.fixed : item)
	})
	if (problem === null) return wrapped ? fail(`Expected a list, got ${show(v)}.`, fixed) : OK
	return fixable ? fail(problem, fixed) : fail(problem)
}

function checkKind(spec: ValueSpec, v: unknown): ValueResult {
	switch (spec.kind) {
		case 'string':
			return checkString(spec, v)
		case 'number':
			return checkNumber(spec, v)
		case 'boolean':
			return checkBoolean(v)
		case 'date':
			return checkDate(v)
		case 'enum':
			return checkEnum(spec.values, v)
		case 'link':
			return checkLink(v)
		case 'list':
			return checkList(spec.of, v)
	}
}

export function checkValue(spec: ValueSpec, v: unknown): ValueResult {
	return checkSingle(spec, v) ?? checkKind(spec, v)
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

const RANK: Record<Strictness, number> = { loose: 0, standard: 1, strict: 2 }

/** Exact name, else a unique case-insensitive match, else null. */
function resolveName(name: string, registry: Registry): string | null {
	if (own(registry.types, name)) return name
	const ci = Object.keys(registry.types).filter((t) => t.toLowerCase() === name.toLowerCase())
	return ci.length === 1 ? ci[0] : null
}

// ---------- merging several objects ----------

interface Merged {
	label: string // "`a` or `b`"
	fields: Record<string, FieldDef>
	aliases: Record<string, string>
	strictness: Strictness | undefined
}

function strictest(types: TypeDef[]): Strictness | undefined {
	let best: Strictness | undefined
	for (const { strictness } of types) {
		if (strictness && (!best || RANK[strictness] > RANK[best])) best = strictness
	}
	return best
}

/** The union of the objects' properties (and shared ones); required if any object requires it. */
function merge(types: TypeDef[], registry: Registry): Merged {
	const fields: Record<string, FieldDef> = {}
	for (const t of registry.shared ? [...types, registry.shared] : types) {
		for (const [key, f] of Object.entries(t.fields)) {
			const prev = own(fields, key)
			fields[key] = prev ? { ...prev, required: prev.required || f.required } : f
		}
	}
	return {
		label: types.map((t) => `\`${t.name}\``).join(' or '),
		fields,
		aliases: registry.aliases,
		strictness: strictest(types),
	}
}

// ---------- resolving a note's types ----------

function missingType(key: string, path: string, registry: Registry): Diagnostic[] {
	const inferred = inferType(path, registry)
	if (!inferred) return []
	return [
		{
			severity: 'warning',
			code: 'missing-type',
			field: key,
			message: `No \`${key}\`; the folder suggests \`${inferred}\`.`,
			fix: {
				tier: 'suggested',
				label: `Set ${key} to ${inferred}`,
				patch: { set: { [key]: inferred } },
			},
		},
	]
}

/**
 * Types named by one type key. The first key is the note's own, so problems
 * there are reported; other keys (e.g. `format`) only add types the schema defines.
 */
function typesFromKey(
	key: string,
	raw: unknown,
	isPrimary: boolean,
	registry: Registry
): { types: TypeDef[]; diags: Diagnostic[] } {
	const list = Array.isArray(raw)
	const names = (list ? raw : [raw]) as unknown[]
	if (!names.every((n): n is string => typeof n === 'string')) {
		const message = `\`${key}\` must be an object name or a list of them, got ${show(raw)}.`
		const diags: Diagnostic[] = isPrimary
			? [{ severity: 'error', code: 'invalid-type', field: key, message }]
			: []
		return { types: [], diags }
	}

	const resolved = names.map((n) => resolveName(n.trim(), registry))
	const known = resolved.filter((n): n is string => n !== null)
	const types = known.map((n) => registry.types[n])
	if (!isPrimary) return { types, diags: [] }

	const diags: Diagnostic[] = names
		.filter((_, i) => resolved[i] === null)
		.map((n) => ({
			severity: 'error',
			code: 'unknown-type',
			field: key,
			message: `Unknown object \`${n.trim()}\`.`,
		}))
	// Same shape (text or list), canonical spelling.
	const fixed = list ? known : known[0]
	if (!diags.length && show(fixed) !== show(raw)) {
		diags.push({
			severity: 'warning',
			code: 'type-format',
			field: key,
			message: `\`${key}\` should be ${show(fixed)}, got ${show(raw)}.`,
			fix: {
				tier: 'safe',
				label: `Set ${key} to ${show(fixed)}`,
				patch: { set: { [key]: fixed } },
			},
		})
	}
	return { types, diags }
}

function resolveTypes(note: Note, fm: Frontmatter, registry: Registry, typeKeys: string[]) {
	const diags: Diagnostic[] = []
	const types: TypeDef[] = []
	typeKeys.forEach((key, i) => {
		const raw = fm[key]
		if (isEmpty(raw)) {
			if (i === 0) diags.push(...missingType(key, note.path, registry))
			return
		}
		const r = typesFromKey(key, raw, i === 0, registry)
		diags.push(...r.diags)
		for (const t of r.types) if (!types.includes(t)) types.push(t)
	})
	addWhenTypes(fm, registry, types)
	return { types, diags }
}

/** `t` is `name`, or extends it (at any depth). */
function isA(t: TypeDef, name: string, registry: Registry): boolean {
	const seen = new Set<string>()
	for (let cur: TypeDef | undefined = t; cur && !seen.has(cur.name);) {
		if (cur.name === name) return true
		seen.add(cur.name)
		cur = cur.extends ? registry.types[cur.extends] : undefined
	}
	return false
}

/**
 * Objects whose `when` the note meets, on top of their parent if they extend one. Repeats
 * until nothing more applies, so a `when` subtype of a `when` object is found too.
 */
function addWhenTypes(fm: Frontmatter, registry: Registry, types: TypeDef[]) {
	const pending = Object.values(registry.types).filter((t) => t.when)
	for (let added = true; added;) {
		added = false
		for (const t of pending) {
			if (types.includes(t) || !matchesWhen(fm, t.when!)) continue
			const parent = t.extends
			if (parent && !types.some((x) => isA(x, parent, registry))) continue
			types.push(t)
			added = true
		}
	}
}

// ---------- checking fields ----------

interface Ctx {
	fm: Frontmatter
	type: Merged
	// whether the note is one or more objects; only then do strictness and required apply
	typed: boolean
	properties: Record<string, PropertyDef>
	strictness: Strictness
	invalidTag?: InvalidTag
	linksToBody?: boolean
}

// ---------- invalid links to the body ----------

const URL_TEXT = /^https?:\/\/\S+$/
const isLinkText = (v: unknown) =>
	typeof v === 'string' && (WIKILINK.test(v.trim()) || URL_TEXT.test(v.trim()))

/** A value that is only links or URLs, in a field that takes neither: moved below the frontmatter. */
function bodyFix(key: string, value: unknown, on?: boolean): Fix | undefined {
	const items = Array.isArray(value) ? value : [value]
	if (!on || !items.length || !items.every(isLinkText)) return undefined
	const line = `${key}: ${items.map((i) => String(i).trim()).join(', ')}`
	return {
		tier: 'safe',
		label: `Move ${key} to the note body`,
		patch: { delete: [key], body: [line] },
	}
}

// ---------- invalid values to tags ----------

const isScalar = (v: unknown) =>
	typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'

/** "New Source!" -> "new-source": the characters a tag may hold. */
const slug = (v: unknown) =>
	String(v)
		.trim()
		.toLowerCase()
		.replace(/[^\p{L}\p{N}_-]+/gu, '-')
		.replace(/^-+|-+$/g, '')

/**
 * Moves unknown enum values to `<prefix>/<field>/<value>` tags, so nothing is lost.
 * Only for enums: other kinds (links, dates, URLs) make poor tags.
 */
function tagFix(
	key: string,
	value: unknown,
	spec: ValueSpec,
	invalidTag?: InvalidTag
): Fix | undefined {
	if (!invalidTag?.fields.includes(key)) return undefined
	const tag = (v: unknown) => (slug(v) ? `${invalidTag.prefix}/${key}/${slug(v)}` : null)
	if (spec.kind === 'enum' && Array.isArray(value)) return oneOfTagFix(key, value, spec, tag)
	if (spec.kind === 'enum') {
		const t = isScalar(value) ? tag(value) : null
		if (!t) return undefined
		return { tier: 'safe', label: `Move ${key} to #${t}`, patch: { delete: [key], addTags: [t] } }
	}
	if (spec.kind === 'list' && spec.of.kind === 'enum') return listTagFix(key, value, spec.of, tag)
	return undefined
}

/** A list where one enum value is expected: keeps the one valid value, tags the rest. */
function oneOfTagFix(
	key: string,
	items: unknown[],
	spec: ValueSpec,
	tag: (v: unknown) => string | null
): Fix | undefined {
	const valid = new Set<unknown>()
	const moved: string[] = []
	for (const item of items) {
		const r = checkKind(spec, item)
		const t = isScalar(item) ? tag(item) : null
		if (r.ok || 'fixed' in r) valid.add(r.ok ? item : r.fixed)
		else if (t) moved.push(t)
		else return undefined
	}
	if (valid.size > 1) return undefined // two valid values: no way to choose
	const tags = moved.map((t) => `#${t}`).join(', ')
	const [kept] = valid
	if (kept === undefined) {
		return {
			tier: 'safe',
			label: `Move ${key} to ${tags}`,
			patch: { delete: [key], addTags: moved },
		}
	}
	return {
		tier: 'safe',
		label: `Keep ${key} ${show(kept).replace(/^"|"$/g, '')}, move ${tags} to tags`,
		patch: { set: { [key]: kept }, addTags: moved },
	}
}

function listTagFix(
	key: string,
	value: unknown,
	of: ValueSpec,
	tag: (v: unknown) => string | null
): Fix | undefined {
	const keep: unknown[] = []
	const moved: string[] = []
	for (const item of Array.isArray(value) ? value : [value]) {
		const r = checkValue(of, item)
		const t = isScalar(item) ? tag(item) : null
		if (r.ok || 'fixed' in r) keep.push(r.ok ? item : r.fixed)
		else if (t) moved.push(t)
		else return undefined
	}
	const patch = keep.length ? { set: { [key]: keep } } : { delete: [key] }
	return {
		tier: 'safe',
		label: `Move ${moved.map((t) => `#${t}`).join(', ')} out of ${key}`,
		patch: { ...patch, addTags: moved },
	}
}

function checkAlias(key: string, value: unknown, canonical: string, { fm, type }: Ctx): Diagnostic {
	if (isEmpty(value)) {
		return {
			severity: 'warning',
			code: 'alias',
			field: key,
			message: `\`${key}\` is an empty old name for \`${canonical}\`.`,
			fix: { tier: 'safe', label: `Remove empty ${key}`, patch: { delete: [key] } },
		}
	}
	// Other non-empty names for the same field: canonical or sibling aliases.
	const rivals = [canonical, ...Object.keys(type.aliases)].filter(
		(k) => k !== key && (k === canonical || type.aliases[k] === canonical) && !isEmpty(fm[k])
	)
	if (rivals.length) {
		return {
			severity: 'warning',
			code: 'alias-conflict',
			field: key,
			message: `\`${key}\` is an old name for \`${canonical}\`, and ${rivals.map((r) => `\`${r}\``).join(', ')} is also set.`,
		}
	}
	return {
		severity: 'warning',
		code: 'alias',
		field: key,
		message: `\`${key}\` is an old name for \`${canonical}\`.`,
		fix: {
			tier: 'safe',
			label: `Rename ${key} to ${canonical}`,
			patch: { set: { [canonical]: value }, delete: [key] },
		},
	}
}

function checkUnknown(key: string, { type, strictness }: Ctx): Diagnostic[] {
	const severity = UNKNOWN_SEVERITY[strictness]
	if (!severity || BUILTIN_KEYS.includes(key)) return []
	return [
		{
			severity,
			code: 'unknown-field',
			field: key,
			message: `\`${key}\` is not a property of ${type.label}.`,
		},
	]
}

function checkField(
	key: string,
	value: unknown,
	field: FieldDef,
	{ invalidTag, linksToBody }: Ctx
): Diagnostic[] {
	if (isEmpty(value)) return [] // reported as missing, if required
	const r = checkValue(field.spec, value)
	if (r.ok) return []
	const fix: Fix | undefined =
		'fixed' in r
			? {
					tier: 'safe',
					label: `Set ${key} to ${show(r.fixed)}`,
					patch: { set: { [key]: r.fixed } },
				}
			: (tagFix(key, value, field.spec, invalidTag) ?? bodyFix(key, value, linksToBody))
	return [
		{
			severity: 'error',
			code: 'invalid-value',
			field: key,
			message: `\`${key}\`: ${r.message}`,
			fix,
		},
	]
}

function checkPresent(key: string, value: unknown, ctx: Ctx): Diagnostic[] {
	const canonical = own(ctx.type.aliases, key)
	if (canonical) return [checkAlias(key, value, canonical, ctx)]
	const field = own(ctx.type.fields, key)
	if (field) return checkField(key, value, field, ctx)
	// Not one of the note's objects' properties: still checked if the vault defines it.
	const property = own(ctx.properties, key)
	const unknown = ctx.typed ? checkUnknown(key, ctx) : []
	if (!property) return unknown
	return [...checkField(key, value, { spec: property.spec, required: false }, ctx), ...unknown]
}

function checkMissing(key: string, field: FieldDef, { fm, type }: Ctx): Diagnostic[] {
	if (!field.required || !isEmpty(fm[key])) return []
	const viaAlias = Object.keys(type.aliases).some(
		(old) => type.aliases[old] === key && !isEmpty(fm[old])
	)
	if (viaAlias) return []
	// An enum of one value has only one possible answer: safe. A default is a guess: suggested.
	const only = field.spec.kind === 'enum' && field.spec.values.length === 1
	const value = only && field.spec.kind === 'enum' ? field.spec.values[0] : field.default
	const fix: Fix | undefined =
		value !== undefined
			? {
					tier: only ? 'safe' : 'suggested',
					label: `Set ${key} to ${show(value)}`,
					patch: { set: { [key]: value } },
				}
			: undefined
	return [
		{
			severity: 'error',
			code: 'missing-required',
			field: key,
			message: `Required property \`${key}\` is missing.`,
			fix,
		},
	]
}

/** Empty properties to delete, when asked for. `skip`: keys reported some other way. */
function checkEmpty(fm: Frontmatter, options: CheckOptions, skip: (key: string) => boolean) {
	if (!options.removeEmpty) return []
	const keep = options.keepEmpty ?? []
	return Object.keys(fm)
		.filter((key) => isEmpty(fm[key]) && !keep.includes(key) && !skip(key))
		.map((key): Diagnostic => ({
			severity: 'hint',
			code: 'empty-field',
			field: key,
			message: `\`${key}\` is empty.`,
			fix: { tier: 'safe', label: `Remove empty ${key}`, patch: { delete: [key] } },
		}))
}

export function checkNote(note: Note, registry: Registry, options: CheckOptions): Diagnostic[] {
	const fm = note.frontmatter ?? {}
	const ignored = ignoredFields(fm)
	if (ignored === 'all') return []

	const typeKeys = options.typeKeys.length ? options.typeKeys : ['type']
	const { types, diags } = resolveTypes(note, fm, registry, typeKeys)
	const type = merge(types, registry)
	const handled = (key: string) =>
		ignored.has(key) || key === IGNORE_KEY || own(type.aliases, key) !== undefined
	diags.push(...checkEmpty(fm, options, handled))

	const typed = types.length > 0
	const ctx: Ctx = {
		fm,
		type,
		typed,
		properties: registry.properties,
		strictness: type.strictness ?? options.strictness,
		invalidTag: options.invalidTag,
		linksToBody: options.linksToBody,
	}
	// An object key is checked as a property only when the vault defines it.
	const skip = (key: string) =>
		ignored.has(key) ||
		key === IGNORE_KEY ||
		(typeKeys.includes(key) && !own(registry.properties, key))

	for (const [key, value] of Object.entries(fm)) {
		if (skip(key) || ignored.has(own(type.aliases, key) ?? '')) continue
		diags.push(...checkPresent(key, value, ctx))
	}
	if (!typed) return diags
	for (const [key, field] of Object.entries(type.fields)) {
		if (!ignored.has(key)) diags.push(...checkMissing(key, field, ctx))
	}
	return diags
}
