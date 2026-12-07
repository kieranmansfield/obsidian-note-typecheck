import type { SchemaFile, SchemaFiles } from './schema'

// Editing the schema file as text, one top-level entry at a time, so every other line
// (comments, anchors, formatting) stays byte for byte. No Obsidian imports: the caller
// serialises an entry with stringifyYaml and hands the text in.

export interface Entry {
	name: string
	start: number
	end: number
	// false: the block uses anchors, aliases or merge keys, which a rewrite would break
	editable: boolean
	// true: the block holds comments, which a rewrite drops
	comments: boolean
}

const KEY =
	/^(?:"((?:[^"\\]|\\.)*)"|'((?:[^']|'')*)'|([^\s#:'"{}[\],&*!|>%@`?-][^:#]*?))\s*:(?:\s|$)/
const ANCHOR = /(^|[\s:,[{-])[&*][\w.-]+|<<\s*:/m
const COMMENT = /(^|\s)#/m

/**
 * The top-level entries of a block-style YAML map, or null when the file is some other
 * shape (flow map, list, several documents). Blank lines and column-0 comments just
 * before a key belong to that key, not to the entry above.
 */
export function findEntries(text: string): Entry[] | null {
	const entries: Entry[] = []
	let cur: { name: string; start: number } | null = null
	let run: number | null = null // start of trailing blank/comment lines
	let pos = 0

	const close = (at: number) => {
		if (!cur) return
		const end = run ?? at
		const block = text.slice(cur.start, end)
		entries.push({
			...cur,
			end,
			editable: !ANCHOR.test(block),
			comments: COMMENT.test(block),
		})
	}

	for (const raw of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
		const line = raw.replace(/\r?\n$/, '')
		const start = pos
		pos += raw.length
		switch (lineKind(line, cur !== null)) {
			case 'bad':
				return null
			case 'gap':
				run ??= start
				continue
			case 'inner':
				run = null
				continue
		}
		const name = keyName(line)
		if (name === undefined) return null
		close(start)
		cur = { name, start }
		run = null
	}
	close(text.length)
	return entries
}

/** bad: the file isn't one block map; gap: blank or comment; inner: inside an entry. */
function lineKind(line: string, inEntry: boolean): 'bad' | 'gap' | 'inner' | 'key' {
	if (line === '---' && !inEntry) return 'gap' // document start marker
	if (line === '---' || line === '...') return 'bad' // several documents
	if (line.trim() === '' || /^\s*#/.test(line)) return 'gap'
	if (/^\s/.test(line)) return inEntry ? 'inner' : 'bad'
	return 'key'
}

function keyName(line: string): string | undefined {
	const m = KEY.exec(line)
	if (!m) return undefined
	return m[1]?.replace(/\\(.)/g, '$1') ?? m[2]?.replace(/''/g, "'") ?? m[3]
}

/**
 * Replace (or append, or with null delete) one entry. Throws when the file can't be
 * edited this way, or the entry is read-only.
 */
export function replaceEntry(text: string, name: string, block: string | null): string {
	const entries = findEntries(text)
	if (!entries) throw new Error('The schema file is not a plain map of entries.')
	const entry = entries.find((e) => e.name === name)
	if (entry && !entry.editable) {
		throw new Error(`\`${name}\` uses YAML anchors or aliases; edit it in the file.`)
	}
	let next = block === null ? '' : block.endsWith('\n') ? block : block + '\n'
	if (text.includes('\r\n')) next = next.replace(/\r?\n/g, '\r\n')
	if (entry) {
		const rest = text.slice(entry.end)
		const before = text.slice(0, entry.start)
		// Deleting the last entry: drop the blank lines that separated it.
		if (!next && !rest.trim()) return before.replace(/(\r?\n)\s*$/, '$1')
		return before + next + rest
	}
	if (!next) return text
	if (!text.trim()) return next
	const eol = text.includes('\r\n') ? '\r\n' : '\n'
	return (text.endsWith('\n') ? text : text + eol) + eol + next
}

// A scalar that reads the same inside [ ]: plain words and numbers, or already quoted.
const FLOW_SAFE = /^(?:[\w.+-][\w .+/-]*|"(?:[^"\\]|\\.)*"|'(?:[^']|'')*')$/

/**
 * `key:\n  - 1\n  - 10` -> `key: [1, 10]`, for lists of plain scalars, so a rewritten
 * entry reads like a hand-written one. Anything else is left as it is.
 */
export function foldLists(yaml: string): string {
	const lines = yaml.split('\n')
	const out: string[] = []
	for (let i = 0; i < lines.length; i++) {
		const head = /^(\s*)(\S.*):$/.exec(lines[i])
		const flow = head ? flowItems(lines, i + 1, head[1].length) : null
		if (!head || !flow) {
			out.push(lines[i])
			continue
		}
		out.push(`${head[1]}${head[2]}: [${flow.items.join(', ')}]`)
		i = flow.end - 1
	}
	return out.join('\n')
}

/** The `- item` lines from lines[from], if they can be written as [a, b]. */
function flowItems(lines: string[], from: number, parent: number) {
	const items: string[] = []
	let indent: string | null = null
	let j = from
	for (; j < lines.length; j++) {
		const m = /^(\s*)- (.*)$/.exec(lines[j])
		if (!m || m[1].length < parent || (indent !== null && m[1] !== indent)) break
		indent = m[1]
		items.push(m[2].trim())
	}
	const deeper = indent !== null && (lines[j] ?? '').startsWith(indent + ' ')
	if (!items.length || deeper || !items.every((v) => FLOW_SAFE.test(v))) return null
	return { items, end: j }
}

// ---------- fields as forms ----------

const BUILTIN = ['string', 'number', 'boolean', 'date', 'enum', 'link']
const OPTIONS = ['required', 'default', 'pattern']

/** One field (or kind, or list item) as the settings page edits it. */
export interface FieldForm {
	kind: string // a built-in kind other than list, or a named kind
	list: boolean
	required: boolean
	default?: unknown
	pattern?: string
	min?: number
	max?: number
	values?: string[]
	target?: string
	// keys the form doesn't show, kept as they are
	extra: Record<string, unknown>
}

const isObject = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v)

/** A field's raw YAML value as a form, or null when it has a shape the form can't show. */
export function toForm(raw: unknown, kinds: string[]): FieldForm | null {
	const isKind = (k: string) => k === 'list' || BUILTIN.includes(k) || kinds.includes(k)
	if (typeof raw === 'string') return isKind(raw) ? shorthandForm(raw) : null
	if (!isObject(raw)) return null
	const named = Object.keys(raw).filter(isKind)
	if (named.length !== 1) return null
	const [kind] = named
	const form = kind === 'list' ? listForm(raw.list, kinds) : specForm(kind, raw[kind])
	if (!form) return null

	form.required = raw.required === true
	if (raw.default !== undefined) form.default = raw.default
	if (typeof raw.pattern === 'string') form.pattern = raw.pattern
	form.extra = {}
	for (const k of Object.keys(raw)) if (k !== kind && !OPTIONS.includes(k)) form.extra[k] = raw[k]
	return form
}

const shorthandForm = (kind: string): FieldForm =>
	kind === 'list'
		? { kind: 'string', list: true, required: false, extra: {} }
		: { kind, list: false, required: false, extra: {} }

// `list: { link: person }`: the item's form, as a list. Item-level options don't fit the form.
function listForm(item: unknown, kinds: string[]): FieldForm | null {
	const form = toForm(item === true ? 'string' : item, kinds)
	if (!form || form.list || form.required || form.default !== undefined) return null
	return Object.keys(form.extra).length ? null : { ...form, list: true }
}

// Reads a built-in kind's argument into the form; false when the form can't show it.
const ARGS = new Map<string, (form: FieldForm, arg: unknown) => boolean>([
	[
		'number',
		(form, arg) => {
			if (arg === true) return true
			if (!Array.isArray(arg) || arg.length !== 2) return false
			if (!arg.every((n) => n === null || typeof n === 'number')) return false
			const [min, max] = arg as (number | null)[]
			if (min !== null) form.min = min
			if (max !== null) form.max = max
			return true
		},
	],
	[
		'enum',
		(form, arg) => {
			if (!Array.isArray(arg) || !arg.every((v) => typeof v === 'string')) return false
			form.values = arg
			return true
		},
	],
	[
		'link',
		(form, arg) => {
			if (typeof arg === 'string' && arg) form.target = arg
			return arg === true || form.target !== undefined
		},
	],
])

function specForm(kind: string, arg: unknown): FieldForm | null {
	const form: FieldForm = { kind, list: false, required: false, extra: {} }
	const read = ARGS.get(kind) ?? ((_: FieldForm, a: unknown) => a === true)
	return read(form, arg) ? form : null
}

/** A form back to raw YAML, in the shortest shape: `title: string` when nothing else is set. */
export function fromForm(form: FieldForm): unknown {
	let arg: unknown = true
	if (form.kind === 'number' && (form.min !== undefined || form.max !== undefined)) {
		arg = [form.min ?? null, form.max ?? null]
	} else if (form.kind === 'enum') arg = form.values ?? []
	else if (form.kind === 'link' && form.target) arg = form.target

	const spec: Record<string, unknown> = { [form.kind]: arg }
	if (form.pattern) spec.pattern = form.pattern
	const short = (o: Record<string, unknown>) =>
		o[form.kind] === true && Object.keys(o).length === 1 ? form.kind : o

	const out: Record<string, unknown> = form.list ? { list: short(spec) } : spec
	if (form.required) out.required = true
	if (form.default !== undefined) out.default = form.default
	Object.assign(out, form.extra)
	return form.list ? out : short(out)
}

/** One line for a field's row: `list of number 1–10, required`. */
export function describeForm(f: FieldForm | null): string {
	if (!f) return 'Edited in the file'
	let kind = KIND_TEXT.get(f.kind)?.(f) ?? f.kind
	if (f.pattern) kind += ` matching ${f.pattern}`
	return [f.list ? `list of ${kind}` : kind, f.required ? 'required' : '']
		.filter(Boolean)
		.join(', ')
}

const KIND_TEXT = new Map<string, (f: FieldForm) => string>([
	['link', (f) => (f.target ? `link to ${f.target}` : 'link')],
	[
		'number',
		(f) =>
			f.min === undefined && f.max === undefined
				? 'number'
				: `number ${f.min ?? '…'}–${f.max ?? '…'}`,
	],
	['enum', (f) => `one of ${(f.values ?? []).join(', ') || '…'}`],
])

/** A form property as its settings control shows it. `default` is the caller's: it needs YAML. */
export function formValue(f: FieldForm, prop: string): unknown {
	switch (prop) {
		case 'list':
		case 'required':
			return f[prop]
		case 'min':
		case 'max':
			return f[prop] === undefined ? '' : String(f[prop])
		case 'values':
			return (f.values ?? []).join('\n')
		default:
			return f[prop as 'kind' | 'pattern' | 'target'] ?? ''
	}
}

const setOrDelete = (f: FieldForm, key: 'pattern' | 'target', text: string) => {
	if (text) f[key] = text
	else delete f[key]
}

const setNumber = (f: FieldForm, key: 'min' | 'max', text: string) => {
	const n = Number(text)
	if (!text.trim()) delete f[key]
	else if (Number.isFinite(n)) f[key] = n
}

function setKind(f: FieldForm, kind: string) {
	f.kind = kind
	delete f.min
	delete f.max
	delete f.values
	delete f.target
	if (kind !== 'string') delete f.pattern
	if (kind === 'enum') f.values = []
}

const EDITS = new Map<string, (f: FieldForm, value: unknown, text: string) => void>([
	['kind', (f, _, text) => setKind(f, text)],
	['list', (f, value) => (f.list = value === true)],
	['required', (f, value) => (f.required = value === true)],
	// the caller parses the YAML; undefined clears it
	['default', (f, value) => (value === undefined ? delete f.default : (f.default = value))],
	['min', (f, _, text) => setNumber(f, 'min', text)],
	['max', (f, _, text) => setNumber(f, 'max', text)],
	[
		'values',
		(f, _, text) =>
			(f.values = text
				.split('\n')
				.map((v) => v.trim())
				.filter(Boolean)),
	],
	['pattern', (f, _, text) => setOrDelete(f, 'pattern', text)],
	['target', (f, _, text) => setOrDelete(f, 'target', text)],
])

/** Apply one settings control's new value to a form. */
export function editForm(f: FieldForm, prop: string, value: unknown): void {
	EDITS.get(prop)?.(f, value, typeof value === 'string' ? value : '')
}

/** An object's own setting (`extends`, `folder`, `strict`, `when`) as its control shows it. */
export function entryValue(def: Record<string, unknown>, prop: string): string {
	if (prop === 'aliases' || prop === 'when') return aliasesToText(def[prop])
	const v = def[prop]
	return typeof v === 'string' ? v : ''
}

// ---------- aliases as text ----------

/** `{ author: [writer, by] }` -> `author: writer, by`, one field per line. */
export function aliasesToText(raw: unknown): string {
	if (!isObject(raw)) return ''
	return Object.entries(raw)
		.map(([field, olds]) => `${field}: ${(Array.isArray(olds) ? olds : [olds]).join(', ')}`)
		.join('\n')
}

export function aliasesFromText(text: string): Record<string, string[]> {
	const out: Record<string, string[]> = {}
	for (const line of text.split('\n')) {
		const i = line.indexOf(':')
		if (i < 0) continue
		const field = line.slice(0, i).trim()
		const olds = line
			.slice(i + 1)
			.split(',')
			.map((o) => o.trim())
			.filter(Boolean)
		if (field && olds.length) out[field] = olds
	}
	return out
}

/** An object's `when` from its text: `franchise: A, B` per line; one value stays text. */
export function whenFromText(text: string): Record<string, string | string[]> {
	const out: Record<string, string | string[]> = {}
	for (const [key, values] of Object.entries(aliasesFromText(text))) {
		out[key] = values.length === 1 ? values[0] : values
	}
	return out
}

// ---------- renaming across files ----------

/** One entry to rewrite: `name` differs from `entry` only for the renamed entry itself. */
export interface RenameEdit {
	file: SchemaFile
	entry: string
	name: string
	value: unknown
}

const mapOf = (v: unknown): Record<string, unknown> => (isObject(v) ? v : {})

/** A value type's name in a field definition: shorthand, a kind key, or inside `list`. */
function renameKind(def: unknown, from: string, to: string): unknown {
	if (def === from) return to
	if (!isObject(def)) return def
	const out: Record<string, unknown> = {}
	for (const [k, v] of Object.entries(def)) {
		out[k === from ? to : k] = k === 'list' ? renameKind(v, from, to) : v
	}
	return out
}

const swap = (v: unknown, from: string, to: string) =>
	Array.isArray(v) ? (v as unknown[]).map((n) => (n === from ? to : n)) : v

function renameInObject(def: unknown, from: string, to: string): unknown {
	if (!isObject(def)) return def
	const out = { ...def }
	if ('properties' in out) out.properties = swap(out.properties, from, to)
	if ('required' in out) out.required = swap(out.required, from, to)
	return out
}

/**
 * Every entry a rename touches, in file order: the renamed entry and each one that
 * refers to it. Throws when `to` is already taken.
 */
export function renameReferences(
	files: SchemaFiles,
	layer: 'valueTypes' | 'properties',
	from: string,
	to: string
): RenameEdit[] {
	if (Object.prototype.hasOwnProperty.call(mapOf(files[layer]), to)) {
		throw new Error(`\`${to}\` already exists.`)
	}
	const edits: RenameEdit[] = []
	const visit = (file: SchemaFile, change: (def: unknown) => unknown, renames: boolean) => {
		for (const [entry, def] of Object.entries(mapOf(files[file]))) {
			const name = renames && entry === from ? to : entry
			const value = change(def)
			if (name !== entry || JSON.stringify(value) !== JSON.stringify(def)) {
				edits.push({ file, entry, name, value })
			}
		}
	}
	if (layer === 'valueTypes') {
		visit('valueTypes', (d) => renameKind(d, from, to), true)
		visit('properties', (d) => renameKind(d, from, to), false)
	} else {
		visit('properties', (d) => d, true)
		visit('objects', (d) => renameInObject(d, from, to), false)
	}
	return edits
}
