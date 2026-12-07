import type { FieldDef, Registry, Strictness, TypeDef, ValueSpec } from './types'

export interface SchemaResult {
	registry: Registry
	errors: string[]
}

const SCALARS = ['string', 'number', 'boolean', 'date'] as const
const BUILTIN = [...SCALARS, 'enum', 'link', 'list']
// Reserved top-level keys: fields shared by every type, and named value kinds. Neither is a type.
const COMMON = 'common'
const KINDS = 'kinds'
const STRICTNESS: Strictness[] = ['strict', 'standard', 'loose']

type Kinds = Record<string, ValueSpec>
type Err = (msg: string) => void

const isObject = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v)

const own = <T>(obj: Record<string, T>, key: string): T | undefined =>
	Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined

/**
 * Turn the parsed schema YAML (a plain object) into a Registry.
 * Bad entries are reported in `errors` and skipped; the rest still loads.
 */
export function parseSchema(raw: unknown): SchemaResult {
	const errors: string[] = []
	const types: Record<string, TypeDef> = {}

	if (raw === null || raw === undefined) return { registry: { types }, errors }
	if (!isObject(raw)) {
		return { registry: { types }, errors: ['Schema must be a map of type names to definitions.'] }
	}

	const registry: Registry = { types }
	const kinds = parseKinds(own(raw, KINDS), (msg) => errors.push(`${KINDS}: ${msg}`))
	for (const [name, def] of Object.entries(raw)) {
		if (name === KINDS) continue
		const err = (msg: string) => errors.push(`${name}: ${msg}`)
		const type = parseType(name, def, kinds, err)
		if (!type) continue
		if (name === COMMON) registry.common = asCommon(type, err)
		else types[name] = type
	}
	resolveExtends(types, (name, msg) => errors.push(`${name}: ${msg}`))
	return { registry, errors }
}

/** `common` is a type with no folder, strictness or parent; its aliases are checked here. */
function asCommon(type: TypeDef, err: Err): TypeDef {
	if (type.folder) err('`folder` does not apply to common fields.')
	if (type.strictness) err('`strict` does not apply to common fields.')
	if (type.extends) err('`extends` does not apply to common fields.')
	delete type.extends
	checkAliases(type, err)
	return type
}

/** `kinds:` names a value spec for reuse: `latlng: { string: true, pattern: ... }`. */
function parseKinds(raw: unknown, err: Err): Kinds {
	const kinds: Kinds = {}
	if (raw === null || raw === undefined) return kinds
	if (!isObject(raw)) {
		err('must be a map of kind names to definitions.')
		return kinds
	}
	// In order, so a kind may build on an earlier one.
	for (const [name, def] of Object.entries(raw)) {
		const e = (msg: string) => err(`kind \`${name}\`: ${msg}`)
		if (BUILTIN.includes(name)) {
			e('shadows a built-in kind.')
			continue
		}
		const field = parseField(def, kinds, e)
		if (!field) continue
		if (field.required || field.default !== undefined) {
			e('`required` and `default` belong on fields, not kinds.')
			continue
		}
		kinds[name] = field.spec
	}
	return kinds
}

const TYPE_KEYS = ['extends', 'folder', 'strict', 'fields', 'aliases']

// undefined: not set; null: set, but not a non-empty string
const nonEmpty = (v: unknown): string | null | undefined =>
	v === undefined ? undefined : typeof v === 'string' && v.trim() ? v.trim() : null

function parseType(name: string, def: unknown, kinds: Kinds, err: Err): TypeDef | null {
	def ??= {}
	if (!isObject(def)) {
		err('definition must be a map.')
		return null
	}
	const type: TypeDef = { name, fields: {}, aliases: {} }

	const parent = nonEmpty(def.extends)
	if (parent === null) err('`extends` must be one type name.')
	else if (parent) type.extends = parent

	const folder = nonEmpty(def.folder)
	if (folder === null) err('`folder` must be a non-empty string.')
	else if (folder) type.folder = folder.replace(/^\/+|\/+$/g, '')

	if (def.strict !== undefined) {
		if (STRICTNESS.includes(def.strict as Strictness)) type.strictness = def.strict as Strictness
		else err(`\`strict\` must be one of ${STRICTNESS.join(', ')}.`)
	}

	parseFields(def.fields ?? {}, type, kinds, err)
	parseAliases(def.aliases ?? {}, type, err)
	for (const key of Object.keys(def)) if (!TYPE_KEYS.includes(key)) err(`unknown key \`${key}\`.`)
	return type
}

function parseFields(raw: unknown, type: TypeDef, kinds: Kinds, err: Err) {
	if (!isObject(raw)) return err('`fields` must be a map.')
	for (const [field, fdef] of Object.entries(raw)) {
		const parsed = parseField(fdef, kinds, (msg) => err(`field \`${field}\`: ${msg}`))
		if (parsed) type.fields[field] = parsed
	}
}

// Targets are checked once inherited fields are in (resolveExtends).
function parseAliases(raw: unknown, type: TypeDef, err: Err) {
	if (!isObject(raw)) return err('`aliases` must be a map.')
	for (const [canonical, olds] of Object.entries(raw)) {
		const list = typeof olds === 'string' ? [olds] : olds
		if (!Array.isArray(list) || !list.every((o) => typeof o === 'string')) {
			err(`aliases for \`${canonical}\` must be a string or list of strings.`)
			continue
		}
		for (const old of list) type.aliases[old] = canonical
	}
}

/** A type's own aliases: each must name a field, and must not be one. */
function checkAliases(type: TypeDef, err: Err) {
	const reported = new Set<string>()
	for (const [old, canonical] of Object.entries(type.aliases)) {
		if (!own(type.fields, canonical) && !reported.has(canonical)) {
			reported.add(canonical)
			err(`alias target \`${canonical}\` is not a declared field.`)
		}
		if (own(type.fields, old)) {
			err(`alias \`${old}\` is also a declared field.`)
			delete type.aliases[old]
		}
	}
}

/**
 * Merge each type's parent into it, parents first: the child's fields and aliases win,
 * strictness is inherited, the folder is not. An unknown parent or a cycle drops `extends`.
 */
function resolveExtends(types: Record<string, TypeDef>, err: (name: string, msg: string) => void) {
	const done = new Set<string>()
	const visit = (t: TypeDef, chain: string[]): void => {
		if (done.has(t.name)) return
		done.add(t.name)
		const parent = t.extends ? own(types, t.extends) : undefined
		let merged = false
		if (t.extends && !parent) err(t.name, `extends unknown type \`${t.extends}\`.`)
		else if (parent && [...chain, t.name].includes(parent.name)) {
			err(t.name, `extends \`${parent.name}\`, which leads back to \`${t.name}\`.`)
		} else if (parent) {
			visit(parent, [...chain, t.name])
			t.fields = { ...parent.fields, ...t.fields }
			t.strictness = t.strictness ?? parent.strictness
			merged = true
		}
		checkAliases(t, (msg) => err(t.name, msg))
		if (!merged || !parent) return void delete t.extends
		// Parent aliases arrive checked; a child's own field or alias of the same name wins.
		for (const [old, canonical] of Object.entries(parent.aliases)) {
			if (!own(t.aliases, old) && !own(t.fields, old)) t.aliases[old] = canonical
		}
	}
	for (const t of Object.values(types)) visit(t, [])
}

function parseField(def: unknown, kinds: Kinds, err: Err): FieldDef | null {
	const isKind = (k: string) => BUILTIN.includes(k) || own(kinds, k) !== undefined
	// shorthand: `title: string`, `coords: latlng`
	if (typeof def === 'string') {
		if (!isKind(def)) {
			err(`unknown kind \`${def}\`.`)
			return null
		}
		def = { [def]: true }
	}
	if (!isObject(def)) {
		err('must be a kind name or a map.')
		return null
	}

	const named = Object.keys(def).filter(isKind)
	if (named.length !== 1) {
		const all = [...BUILTIN, ...Object.keys(kinds)]
		err(`needs exactly one of ${all.join(', ')}.`)
		return null
	}
	const spec = kindSpec(named[0], def, kinds, err)
	if (!spec) return null

	const unknown = Object.keys(def).filter(
		(k) => !isKind(k) && !['required', 'default', 'pattern'].includes(k)
	)
	if (unknown.length) err(`unknown key(s) ${unknown.map((k) => `\`${k}\``).join(', ')}.`)
	if (def.required !== undefined && typeof def.required !== 'boolean') {
		err('`required` must be true or false.')
	}
	const field: FieldDef = { spec, required: def.required === true }
	if (def.default !== undefined) field.default = def.default
	return field
}

/** The spec a field's one kind key names, with its pattern applied. */
function kindSpec(
	kind: string,
	def: Record<string, unknown>,
	kinds: Kinds,
	err: Err
): ValueSpec | null {
	let spec: ValueSpec | null | undefined
	if (BUILTIN.includes(kind)) spec = parseSpec(kind, def[kind], kinds, err)
	else if (def[kind] === true) spec = own(kinds, kind)
	else err(`\`${kind}\` takes true.`)
	if (!spec || def.pattern === undefined) return spec ?? null
	return withPattern(spec, def.pattern, err)
}

function withPattern(spec: ValueSpec, pattern: unknown, err: Err): ValueSpec | null {
	if (spec.kind !== 'string') {
		err('`pattern` applies only to string fields.')
		return null
	}
	if (typeof pattern !== 'string' || !pattern) {
		err('`pattern` must be a regular expression, as text.')
		return null
	}
	try {
		new RegExp(pattern)
	} catch {
		err(`pattern \`${pattern}\` is not a valid regular expression.`)
		return null
	}
	return { kind: 'string', pattern }
}

function parseSpec(kind: string, arg: unknown, kinds: Kinds, err: Err): ValueSpec | null {
	switch (kind) {
		case 'string':
		case 'boolean':
		case 'date':
			return { kind }
		case 'number': {
			if (arg === true) return { kind }
			if (
				Array.isArray(arg) &&
				arg.length === 2 &&
				arg.every((n) => n === null || typeof n === 'number')
			) {
				const spec: { kind: 'number'; min?: number; max?: number } = { kind }
				if (arg[0] !== null) spec.min = arg[0] as number
				if (arg[1] !== null) spec.max = arg[1] as number
				return spec
			}
			err('`number` must be true or [min, max] (use null for an open end).')
			return null
		}
		case 'enum':
			if (Array.isArray(arg) && arg.length && arg.every((v) => typeof v === 'string')) {
				return { kind, values: arg }
			}
			err('`enum` must be a non-empty list of strings.')
			return null
		case 'link':
			if (arg === true) return { kind }
			if (typeof arg === 'string' && arg) return { kind, target: arg }
			err('`link` must be true or a type name.')
			return null
		case 'list': {
			if (Array.isArray(arg)) {
				err('`list` takes one element kind, not a list.')
				return null
			}
			// `list: string` or `list: { link: person }`
			const inner = parseField(arg === true ? 'string' : arg, kinds, err)
			if (!inner) return null
			if (inner.spec.kind === 'list') {
				err('nested lists are not supported.')
				return null
			}
			return { kind, of: inner.spec }
		}
	}
	return null
}
