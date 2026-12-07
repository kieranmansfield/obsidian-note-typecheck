// Pure data model. No Obsidian imports anywhere under core/.

export type Frontmatter = Record<string, unknown>

export type Strictness = 'strict' | 'standard' | 'loose'

export type ValueSpec =
	// pattern: regex source, matched against the whole value
	| { kind: 'string'; pattern?: string }
	| { kind: 'boolean' }
	| { kind: 'date' }
	| { kind: 'number'; min?: number; max?: number }
	| { kind: 'enum'; values: string[] }
	// target: required type of the linked note (checked in a later build step)
	| { kind: 'link'; target?: string }
	| { kind: 'list'; of: ValueSpec }

export interface FieldDef {
	spec: ValueSpec
	required: boolean
	default?: unknown
}

export interface TypeDef {
	name: string
	// parent object; its properties and required flags are already merged in
	extends?: string
	folder?: string
	strictness?: Strictness
	// applies to a note whose properties have these values (normalized by conditionValue);
	// with `extends`, only on top of the parent. Not inherited.
	when?: Record<string, string[]>
	// the object's properties, as their vault-wide definitions, with its required flags
	fields: Record<string, FieldDef>
}

/** A property, defined once for the whole vault. */
export interface PropertyDef {
	spec: ValueSpec
	default?: unknown
	// old names, renamed to this property on any note
	aliases: string[]
}

export interface Registry {
	// objects (note types)
	types: Record<string, TypeDef>
	// properties every object may have (the reserved `shared` object)
	shared?: TypeDef
	properties: Record<string, PropertyDef>
	// old name -> property, from every property's aliases
	aliases: Record<string, string>
}

export type Severity = 'error' | 'warning' | 'hint'

export type FixTier = 'safe' | 'suggested' | 'manual'

export interface Patch {
	set?: Frontmatter
	delete?: string[]
	// merged into the note's `tags`, never replacing them
	addTags?: string[]
	// lines for the note body, just below the frontmatter (not applied by applyPatch)
	body?: string[]
}

export interface Fix {
	tier: Exclude<FixTier, 'manual'>
	label: string
	patch: Patch
}

export interface Diagnostic {
	severity: Severity
	code: string
	message: string
	field?: string
	fix?: Fix
}

export interface CheckOptions {
	// First key is the note's own type; later keys (e.g. `format`) add types.
	typeKeys: string[]
	strictness: Strictness
	// Offer to delete null, blank and empty-list properties, except `keepEmpty`.
	removeEmpty?: boolean
	keepEmpty?: string[]
	// For these fields, an unknown enum value moves to the tag <prefix>/<field>/<value>.
	invalidTag?: InvalidTag
	// Move values that are only links or URLs, where the field takes neither, to the body.
	linksToBody?: boolean
}

export interface InvalidTag {
	prefix: string
	fields: string[]
}

export interface Note {
	path: string
	frontmatter: Frontmatter | undefined
}
