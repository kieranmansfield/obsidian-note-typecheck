import type { FieldDef, Registry, Strictness, TypeDef, ValueSpec } from './types'

export interface SchemaResult {
	registry: Registry
	errors: string[]
}

const SCALARS = ['string', 'number', 'boolean', 'date'] as const
const KINDS = [...SCALARS, 'enum', 'link', 'list']
// Reserved top-level key: fields shared by every type, not a type itself.
const COMMON = 'common'
const STRICTNESS: Strictness[] = ['strict', 'standard', 'loose']

const isObject = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v)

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
	for (const [name, def] of Object.entries(raw)) {
		const err = (msg: string) => errors.push(`${name}: ${msg}`)
		const type = parseType(name, def, err)
		if (!type) continue
		if (name !== COMMON) types[name] = type
		else {
			if (type.folder) err('`folder` does not apply to common fields.')
			if (type.strictness) err('`strict` does not apply to common fields.')
			registry.common = type
		}
	}
	return { registry, errors }
}

function parseType(name: string, def: unknown, err: (msg: string) => void): TypeDef | null {
	if (def === null || def === undefined) def = {}
	if (!isObject(def)) {
		err('definition must be a map.')
		return null
	}
	const type: TypeDef = { name, fields: {}, aliases: {} }

	if (def.folder !== undefined) {
		if (typeof def.folder === 'string' && def.folder.trim()) {
			type.folder = def.folder.trim().replace(/^\/+|\/+$/g, '')
		} else err('`folder` must be a non-empty string.')
	}

	if (def.strict !== undefined) {
		if (STRICTNESS.includes(def.strict as Strictness)) type.strictness = def.strict as Strictness
		else err(`\`strict\` must be one of ${STRICTNESS.join(', ')}.`)
	}

	const fields = def.fields ?? {}
	if (!isObject(fields)) err('`fields` must be a map.')
	else {
		for (const [field, fdef] of Object.entries(fields)) {
			const parsed = parseField(fdef, (msg) => err(`field \`${field}\`: ${msg}`))
			if (parsed) type.fields[field] = parsed
		}
	}

	const aliases = def.aliases ?? {}
	if (!isObject(aliases)) err('`aliases` must be a map.')
	else {
		for (const [canonical, olds] of Object.entries(aliases)) {
			const list = typeof olds === 'string' ? [olds] : olds
			if (!Array.isArray(list) || !list.every((o) => typeof o === 'string')) {
				err(`aliases for \`${canonical}\` must be a string or list of strings.`)
				continue
			}
			if (!type.fields[canonical]) err(`alias target \`${canonical}\` is not a declared field.`)
			for (const old of list) {
				if (type.fields[old]) err(`alias \`${old}\` is also a declared field.`)
				else type.aliases[old] = canonical
			}
		}
	}

	for (const key of Object.keys(def)) {
		if (!['folder', 'strict', 'fields', 'aliases'].includes(key)) err(`unknown key \`${key}\`.`)
	}
	return type
}

function parseField(def: unknown, err: (msg: string) => void): FieldDef | null {
	// shorthand: `title: string`
	if (typeof def === 'string') def = { [def]: true }
	if (!isObject(def)) {
		err('must be a kind name or a map.')
		return null
	}

	const kinds = Object.keys(def).filter((k) => KINDS.includes(k))
	if (kinds.length !== 1) {
		err(`needs exactly one of ${KINDS.join(', ')}.`)
		return null
	}
	const spec = parseSpec(kinds[0], def[kinds[0]], err)
	if (!spec) return null

	const unknown = Object.keys(def).filter(
		(k) => !KINDS.includes(k) && k !== 'required' && k !== 'default'
	)
	if (unknown.length) err(`unknown key(s) ${unknown.map((k) => `\`${k}\``).join(', ')}.`)

	if (def.required !== undefined && typeof def.required !== 'boolean') {
		err('`required` must be true or false.')
	}
	const field: FieldDef = { spec, required: def.required === true }
	if (def.default !== undefined) field.default = def.default
	return field
}

function parseSpec(kind: string, arg: unknown, err: (msg: string) => void): ValueSpec | null {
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
			const inner = parseField(arg === true ? 'string' : arg, err)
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
