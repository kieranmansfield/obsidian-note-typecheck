import type { FieldDef, PropertyDef, Registry, Strictness, TypeDef, ValueSpec } from './types'
import { conditionValue } from './when'

export interface SchemaResult {
	registry: Registry
	errors: string[]
}

/** The three schema files, as `parseYaml` returns them (undefined when a file is missing). */
export interface SchemaFiles {
	valueTypes: unknown
	properties: unknown
	objects: unknown
}

export type SchemaFile = keyof SchemaFiles

export const SCHEMA_FILES: Record<SchemaFile, string> = {
	valueTypes: 'value-types.yaml',
	properties: 'properties.yaml',
	objects: 'objects.yaml',
}

const SCALARS = ['string', 'number', 'boolean', 'date'] as const
const BUILTIN = [...SCALARS, 'enum', 'link', 'list']
// Reserved object: properties every object may have. It is not an object itself.
export const SHARED = 'shared'
const STRICTNESS: Strictness[] = ['strict', 'standard', 'loose']

/** Value types the plugin defines; a value-types.yaml entry of the same name replaces one. */
export const READY_MADE: Record<string, ValueSpec> = {
	email: { kind: 'string', pattern: '[^\\s@]+@[^\\s@]+\\.[^\\s@]+' },
	url: { kind: 'string', pattern: 'https?://\\S+' },
	phone: { kind: 'string', pattern: '(?=(?:\\D*\\d){7})[+\\d\\s().-]+' },
	latlng: {
		kind: 'string',
		pattern:
			'-?(?:90(?:\\.0+)?|[1-8]?\\d(?:\\.\\d+)?),\\s*-?(?:180(?:\\.0+)?|(?:1[0-7]\\d|[1-9]?\\d)(?:\\.\\d+)?)',
	},
}

type Kinds = Record<string, ValueSpec>
type Err = (msg: string) => void
// errors for one entry of one file
type ErrFor = (entry: string | null) => Err

const isObject = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v)

const own = <T>(obj: Record<string, T>, key: string): T | undefined =>
	Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined

const isNames = (v: unknown): v is string[] =>
	Array.isArray(v) && v.every((n) => typeof n === 'string')

/** A map file's entries; anything else is reported and read as empty. */
function entries(raw: unknown, err: Err): [string, unknown][] {
	if (raw === null || raw === undefined) return []
	if (isObject(raw)) return Object.entries(raw)
	err('must be a map of names to definitions.')
	return []
}

/**
 * Turn the three parsed schema files into a Registry.
 * Bad entries are reported in `errors` and skipped; the rest still loads.
 */
export function parseSchemaFiles(files: SchemaFiles): SchemaResult {
	const errors: string[] = []
	const errFor =
		(file: SchemaFile): ErrFor =>
		(entry) =>
		(msg) =>
			errors.push(`${SCHEMA_FILES[file]}: ${entry === null ? '' : `${entry}: `}${msg}`)
	const kinds = parseValueTypes(files.valueTypes, errFor('valueTypes'))
	const properties = parseProperties(files.properties, kinds, errFor('properties'))
	const registry: Registry = {
		types: {},
		properties,
		aliases: aliasMap(properties, errFor('properties')),
	}
	// a property whose own definition is broken is reported once, in properties.yaml
	const declared = new Set(isObject(files.properties) ? Object.keys(files.properties) : [])
	parseObjects(files.objects, registry, declared, errFor('objects'))
	return { registry, errors }
}

/** Every value type's spec by name (ready-made included), ignoring errors. */
export function valueTypeSpecs(raw: unknown): Record<string, ValueSpec> {
	return parseValueTypes(raw, () => () => {})
}

/** Ready-made value types, then the file's, in order: each may use an earlier one. */
function parseValueTypes(raw: unknown, err: ErrFor): Kinds {
	const kinds: Kinds = { ...READY_MADE }
	for (const [name, def] of entries(raw, err(null))) {
		const e = err(name)
		if (BUILTIN.includes(name)) {
			e('shadows a built-in kind.')
			continue
		}
		const field = parseField(def, kinds, e)
		if (!field) continue
		if (field.required || field.default !== undefined) {
			e('`required` and `default` belong on properties and objects, not value types.')
			continue
		}
		kinds[name] = field.spec
	}
	return kinds
}

function parseProperties(raw: unknown, kinds: Kinds, err: ErrFor): Record<string, PropertyDef> {
	const properties: Record<string, PropertyDef> = {}
	for (const [name, def] of entries(raw, err(null))) {
		const e = err(name)
		const { rest, aliases } = splitProperty(def, e)
		const field = parseField(rest, kinds, e)
		if (!field) continue
		const property: PropertyDef = { spec: field.spec, aliases }
		if (field.default !== undefined) property.default = field.default
		properties[name] = property
	}
	return properties
}

/** A property's own keys (`aliases`) apart from its value spec; `required` is refused. */
function splitProperty(def: unknown, err: Err): { rest: unknown; aliases: string[] } {
	if (!isObject(def)) return { rest: def, aliases: [] }
	const { aliases, required, ...rest } = def
	if (required !== undefined) err('`required` belongs on objects, not properties.')
	if (aliases === undefined) return { rest, aliases: [] }
	if (typeof aliases === 'string') return { rest, aliases: [aliases] }
	if (isNames(aliases)) return { rest, aliases }
	err('`aliases` must be a name or a list of names.')
	return { rest, aliases: [] }
}

function aliasMap(properties: Record<string, PropertyDef>, err: ErrFor): Record<string, string> {
	const map: Record<string, string> = {}
	for (const [name, { aliases }] of Object.entries(properties)) {
		for (const old of aliases) {
			const taken = own(map, old)
			if (own(properties, old)) err(name)(`alias \`${old}\` is also a property.`)
			else if (taken) err(name)(`alias \`${old}\` is already an alias of \`${taken}\`.`)
			else map[old] = name
		}
	}
	return map
}

const OBJECT_KEYS = ['extends', 'folder', 'strict', 'when', 'properties', 'required']

// undefined: not set; null: set, but not a non-empty string
const nonEmpty = (v: unknown): string | null | undefined =>
	v === undefined ? undefined : typeof v === 'string' && v.trim() ? v.trim() : null

function parseObjects(raw: unknown, registry: Registry, declared: Set<string>, err: ErrFor) {
	const required = new Map<string, string[]>()
	for (const [name, def] of entries(raw, err(null))) {
		const e = err(name)
		const parsed = parseObject(name, def ?? {}, registry.properties, declared, e)
		if (!parsed) continue
		required.set(name, parsed.required)
		if (name !== SHARED) registry.types[name] = parsed.type
		else registry.shared = asShared(parsed.type, e)
	}
	const markRequired = (t: TypeDef) => {
		for (const p of required.get(t.name) ?? []) {
			const field = own(t.fields, p)
			if (field) t.fields[p] = { ...field, required: true }
			else err(t.name)(`\`required\` lists \`${p}\`, which the object doesn't list.`)
		}
	}
	resolveExtends(registry.types, err, markRequired)
	if (registry.shared) markRequired(registry.shared)
}

function parseObject(
	name: string,
	def: unknown,
	properties: Record<string, PropertyDef>,
	declared: Set<string>,
	err: Err
): { type: TypeDef; required: string[] } | null {
	if (!isObject(def)) {
		err('definition must be a map.')
		return null
	}
	const type: TypeDef = { name, fields: {} }
	parseObjectSettings(def, type, err)
	for (const p of names(def.properties, '`properties`', err)) {
		const property = own(properties, p)
		if (property) type.fields[p] = fieldOf(property)
		else if (!declared.has(p)) err(`unknown property \`${p}\`.`)
	}
	const required = names(def.required, '`required`', err)
	for (const key of Object.keys(def)) if (!OBJECT_KEYS.includes(key)) err(`unknown key \`${key}\`.`)
	return { type, required }
}

/** `extends`, `folder` and `strict`. */
function parseObjectSettings(def: Record<string, unknown>, type: TypeDef, err: Err) {
	const parent = nonEmpty(def.extends)
	if (parent === null) err('`extends` must be one object name.')
	else if (parent) type.extends = parent

	const folder = nonEmpty(def.folder)
	if (folder === null) err('`folder` must be a non-empty string.')
	else if (folder) type.folder = folder.replace(/^\/+|\/+$/g, '')

	if (def.strict !== undefined) {
		if (STRICTNESS.includes(def.strict as Strictness)) type.strictness = def.strict as Strictness
		else err(`\`strict\` must be one of ${STRICTNESS.join(', ')}.`)
	}

	if (def.when !== undefined) {
		const when = parseWhen(def.when)
		if (when) type.when = when
		else err('`when` must map property names to a value or a list of values.')
	}
}

/** `{ franchise: [A, B], format: film }` -> normalized values per property; null if malformed. */
function parseWhen(raw: unknown): Record<string, string[]> | null {
	if (!isObject(raw)) return null
	const when: Record<string, string[]> = {}
	for (const [key, v] of Object.entries(raw)) {
		const values = Array.isArray(v) ? (v as unknown[]) : [v]
		if (!values.length || !values.every((x) => typeof x === 'string' || typeof x === 'number')) {
			return null
		}
		when[key] = values.map(conditionValue)
	}
	return when
}

const names = (v: unknown, what: string, err: Err): string[] => {
	if (v === undefined || v === null) return []
	if (isNames(v)) return v
	err(`${what} must be a list of property names.`)
	return []
}

const fieldOf = (p: PropertyDef): FieldDef =>
	p.default === undefined
		? { spec: p.spec, required: false }
		: { spec: p.spec, required: false, default: p.default }

/** `shared` has no folder, strictness or parent. */
function asShared(type: TypeDef, err: Err): TypeDef {
	if (type.folder) err('`folder` does not apply to shared.')
	if (type.strictness) err('`strict` does not apply to shared.')
	if (type.extends) err('`extends` does not apply to shared.')
	if (type.when) err('`when` does not apply to shared.')
	delete type.when
	delete type.folder
	delete type.strictness
	delete type.extends
	return type
}

/**
 * Merge each object's parent into it, parents first: the child's own properties come
 * after the parent's, strictness is inherited, the folder is not. `after` runs once an
 * object is merged, so a parent's required flags reach its children. An unknown parent
 * or a cycle drops `extends`.
 */
function resolveExtends(types: Record<string, TypeDef>, err: ErrFor, after: (t: TypeDef) => void) {
	const done = new Set<string>()
	const visit = (t: TypeDef, chain: string[]): void => {
		if (done.has(t.name)) return
		done.add(t.name)
		const parent = t.extends ? own(types, t.extends) : undefined
		if (t.extends && !parent) err(t.name)(`extends unknown object \`${t.extends}\`.`)
		else if (parent && [...chain, t.name].includes(parent.name)) {
			err(t.name)(`extends \`${parent.name}\`, which leads back to \`${t.name}\`.`)
			delete t.extends
		} else if (parent) {
			visit(parent, [...chain, t.name])
			t.fields = { ...parent.fields, ...t.fields }
			t.strictness = t.strictness ?? parent.strictness
		}
		if (!parent) delete t.extends
		after(t)
	}
	for (const t of Object.values(types)) visit(t, [])
}

export function parseField(def: unknown, kinds: Kinds, err: Err): FieldDef | null {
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
