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
	// parent type; its fields and aliases are already merged in
	extends?: string
	folder?: string
	strictness?: Strictness
	fields: Record<string, FieldDef>
	// old name -> canonical field name
	aliases: Record<string, string>
}

export interface Registry {
	types: Record<string, TypeDef>
	// Top-level `common:` in the schema: fields every typed note may have.
	common?: TypeDef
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
