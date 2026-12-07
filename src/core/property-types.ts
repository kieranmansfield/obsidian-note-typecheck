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

/** The Obsidian property type each property implies. */
export function propertyTypes(registry: Registry): Record<string, PropertyType> {
	const types: Record<string, PropertyType> = {}
	for (const [key, { spec }] of Object.entries(registry.properties)) {
		if (!OWN.includes(key)) types[key] = TYPE_OF[spec.kind]
	}
	return types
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
