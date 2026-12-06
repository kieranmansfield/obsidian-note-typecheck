import type { Registry, ValueSpec } from './types'

/** Obsidian's property types, as stored in `.obsidian/types.json`. */
export type PropertyType = 'text' | 'multitext' | 'number' | 'checkbox' | 'date'

// Obsidian manages these itself.
const OWN = ['tags', 'aliases', 'cssclasses']

const TYPE_OF: Record<ValueSpec['kind'], PropertyType> = {
	string: 'text',
	enum: 'text',
	link: 'text',
	list: 'multitext',
	number: 'number',
	boolean: 'checkbox',
	date: 'date',
}

export interface PropertyTypes {
	types: Record<string, PropertyType>
	// properties two schema types declare as different Obsidian types: left alone
	conflicts: string[]
}

/** The Obsidian property type each schema field implies. */
export function propertyTypes(registry: Registry): PropertyTypes {
	const types: Record<string, PropertyType> = {}
	const conflicts = new Set<string>()
	const defs = [...Object.values(registry.types), ...(registry.common ? [registry.common] : [])]
	for (const def of defs) {
		for (const [key, field] of Object.entries(def.fields)) {
			const type = TYPE_OF[field.spec.kind]
			const prev = Object.prototype.hasOwnProperty.call(types, key) ? types[key] : undefined
			if (prev && prev !== type) conflicts.add(key)
			else types[key] = type
		}
	}
	for (const key of [...conflicts, ...OWN]) delete types[key]
	return { types, conflicts: [...conflicts].sort() }
}

export interface TypeChange {
	property: string
	from: string | undefined // undefined: Automatic
	to: PropertyType
}

/** What would change in `current` (types.json's `types`). */
export function typeChanges(
	wanted: Record<string, PropertyType>,
	current: Record<string, string>
): TypeChange[] {
	return Object.keys(wanted)
		.sort()
		.map((property) => ({ property, from: current[property], to: wanted[property] }))
		.filter((c) => c.from !== c.to)
}
