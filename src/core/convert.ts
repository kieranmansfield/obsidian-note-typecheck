// The single-file schema (types with fields, `kinds:`, `common:`) as the three files.
import { parseField, parseSchemaFiles, SHARED, type SchemaResult, valueTypeSpecs } from './schema'
import type { ValueSpec } from './types'

/** Objects whose field took a different definition than the property now has. */
export interface PropertyChange {
	property: string
	objects: string[]
	from: ValueSpec
	to: ValueSpec
}

export interface Conversion {
	files: {
		valueTypes: Record<string, unknown>
		properties: Record<string, unknown>
		objects: Record<string, unknown>
	}
	changes: PropertyChange[]
	// what has no place in the new files, as messages
	dropped: string[]
}

type Raw = Record<string, unknown>

// One object's declaration of a field: its definition without `required`, and that spec as text.
interface Use {
	object: string
	def: unknown
	spec: ValueSpec | null
	key: string
}

const isObject = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v)

const OLD_KINDS = 'kinds'
const OLD_COMMON = 'common'

export function convertSchema(raw: unknown): Conversion {
	const files: Conversion['files'] = { valueTypes: {}, properties: {}, objects: {} }
	if (!isObject(raw)) return { files, changes: [], dropped: [] }
	if (isObject(raw[OLD_KINDS])) files.valueTypes = { ...raw[OLD_KINDS] }
	const kinds = valueTypeSpecs(raw[OLD_KINDS])

	const uses = new Map<string, Use[]>()
	const aliases = new Map<string, string[]>()
	for (const [name, def] of Object.entries(raw)) {
		if (name === OLD_KINDS) continue
		const object = name === OLD_COMMON ? SHARED : name
		files.objects[object] = isObject(def) ? convertObject(object, def, kinds, uses, aliases) : def
	}

	const changes: PropertyChange[] = []
	for (const [property, list] of uses) {
		const kept = mostUsed(list)
		files.properties[property] = withAliases(kept.def, aliases.get(property))
		changes.push(...changesFrom(property, list, kept))
	}
	const dropped = [...aliases]
		.filter(([canonical]) => !uses.has(canonical))
		.map(
			([canonical, olds]) =>
				`aliases ${olds.join(', ')} for \`${canonical}\`, which no type declares.`
		)
	if (raw[OLD_KINDS] !== undefined && raw[OLD_KINDS] !== null && !isObject(raw[OLD_KINDS])) {
		dropped.push('`kinds`, which is not a map.')
	}
	return { files, changes, dropped }
}

/** A type's fields become its property list; the fields go to `uses`, its aliases to `aliases`. */
function convertObject(
	object: string,
	def: Raw,
	kinds: Record<string, ValueSpec>,
	uses: Map<string, Use[]>,
	aliases: Map<string, string[]>
): Raw {
	const { fields, aliases: own, ...rest } = def
	const out: Raw = { ...rest }
	const properties: string[] = []
	const required: string[] = []
	for (const [field, fdef] of Object.entries(isObject(fields) ? fields : {})) {
		properties.push(field)
		const { def: stripped, required: isRequired } = stripRequired(fdef)
		if (isRequired) required.push(field)
		const spec = parseField(stripped, kinds, () => {})?.spec ?? null
		const list = uses.get(field) ?? []
		list.push({ object, def: stripped, spec, key: JSON.stringify(spec) })
		uses.set(field, list)
	}
	if (properties.length) out.properties = properties
	if (required.length) out.required = required
	for (const [canonical, olds] of Object.entries(isObject(own) ? own : {})) {
		const merged = new Set([
			...(aliases.get(canonical) ?? []),
			...(Array.isArray(olds) ? (olds as unknown[]) : [olds]),
		])
		aliases.set(
			canonical,
			[...merged].filter((o): o is string => typeof o === 'string')
		)
	}
	return out
}

/** `{ string: true, required: true }` -> `string`; other keys stay. */
function stripRequired(def: unknown): { def: unknown; required: boolean } {
	if (!isObject(def)) return { def, required: false }
	const { required, ...rest } = def
	const keys = Object.keys(rest)
	const short = keys.length === 1 && rest[keys[0]] === true ? keys[0] : rest
	return { def: short, required: required === true }
}

/** The definition most objects use; a tie goes to the first declared. */
function mostUsed(list: Use[]): Use {
	const count = new Map<string, number>()
	for (const u of list) count.set(u.key, (count.get(u.key) ?? 0) + 1)
	return list.reduce((best, u) => ((count.get(u.key) ?? 0) > (count.get(best.key) ?? 0) ? u : best))
}

function changesFrom(property: string, list: Use[], kept: Use): PropertyChange[] {
	const by = new Map<string, Use[]>()
	for (const u of list) if (u.key !== kept.key) by.set(u.key, [...(by.get(u.key) ?? []), u])
	const changes: PropertyChange[] = []
	for (const group of by.values()) {
		const from = group[0].spec
		if (from && kept.spec) {
			changes.push({ property, objects: group.map((u) => u.object), from, to: kept.spec })
		}
	}
	return changes
}

function withAliases(def: unknown, olds: string[] | undefined): unknown {
	if (!olds?.length) return def
	if (typeof def === 'string') return { [def]: true, aliases: olds }
	return isObject(def) ? { ...def, aliases: olds } : def
}

/** Checks with a single-file schema by converting it in memory. */
export function parseLegacySchema(raw: unknown): SchemaResult {
	const none = { valueTypes: undefined, properties: undefined, objects: undefined }
	if (raw !== null && raw !== undefined && !isObject(raw)) {
		return {
			registry: parseSchemaFiles(none).registry,
			errors: ['Schema must be a map of type names to definitions.'],
		}
	}
	if (!isObject(raw)) return parseSchemaFiles(none)
	const { files, dropped } = convertSchema(raw)
	const result = parseSchemaFiles(files)
	result.errors.push(...dropped.map((d) => `Dropped ${d}`))
	return result
}

/** A spec in words: `number 0–10`, `list of one of a, b`. */
function describeSpec(spec: ValueSpec): string {
	switch (spec.kind) {
		case 'string':
			return spec.pattern ? `text matching ${spec.pattern}` : 'text'
		case 'boolean':
			return 'checkbox'
		case 'number':
			return spec.min === undefined && spec.max === undefined
				? 'number'
				: `number ${spec.min ?? '…'}–${spec.max ?? '…'}`
		case 'enum':
			return `one of ${spec.values.join(', ')}`
		case 'link':
			return spec.target ? `link to ${spec.target}` : 'link'
		case 'list':
			return `list of ${describeSpec(spec.of)}`
		default:
			return spec.kind
	}
}

/** `rating, in place: now number 0–10, was number 1–5` */
export const changeText = (c: PropertyChange) =>
	`${c.property}, in ${c.objects.join(' and ')}: now ${describeSpec(c.to)}, was ${describeSpec(c.from)}`
