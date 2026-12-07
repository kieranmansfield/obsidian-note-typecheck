import {
	type App,
	Modal,
	normalizePath,
	Notice,
	parseYaml,
	Setting,
	type SettingDefinitionItem,
	type SettingGroupItem,
	stringifyYaml,
} from 'obsidian'
import { parseLegacySchema as parseSchema } from '../core/convert'
import {
	aliasesFromText,
	describeForm,
	editForm,
	type Entry,
	entryValue,
	type FieldForm,
	findEntries,
	foldLists,
	formValue,
	fromForm,
	replaceEntry,
	toForm,
} from '../core/schema-edit'

// The schema file stays the source of truth. The editor works on the file's raw YAML
// (not the parsed schema), so shorthand and keys it doesn't show survive, and each save
// rewrites only the entry that changed.

type Raw = Record<string, unknown>
const RESERVED = ['common', 'kinds']
const BUILTIN = ['string', 'number', 'boolean', 'date', 'enum', 'link']
const SAVE_DELAY = 600

const isObject = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v)
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))

export class SchemaStore {
	text: string | null = null // null: no schema file
	raw: Raw = {}
	problem: string | null = null // why the file can't be edited here
	private entries: Entry[] = []
	private base = new Map<string, string>() // entry -> its block as last read
	private timers = new Map<string, number>()
	private confirmed = new Set<string>() // entries whose comments may be dropped
	private signature = ''
	onChange: () => void = () => {}

	constructor(
		private app: App,
		private path: () => string
	) {}

	private get file() {
		return this.app.vault.getFileByPath(normalizePath(this.path()))
	}

	/** Re-read the file. Re-renders only when what the pages show has changed. */
	async load(): Promise<void> {
		if (this.timers.size) return // a save is pending; it reloads when done
		const file = this.file
		this.read(file ? await this.app.vault.read(file) : null)
		const sig = JSON.stringify([this.text === null, this.problem, this.raw, this.entries])
		if (sig !== this.signature) {
			this.signature = sig
			this.onChange()
		}
	}

	// fallow-ignore-next-line complexity -- Obsidian UI glue; tests cover src/core only
	private read(text: string | null) {
		this.text = text
		this.problem = null
		this.raw = {}
		this.entries = []
		if (text === null) return
		let raw: unknown
		try {
			raw = parseYaml(text) ?? {}
		} catch (e) {
			this.problem = `The file isn't valid YAML: ${errorText(e)}`
			return
		}
		const entries = findEntries(text)
		if (!isObject(raw)) this.problem = 'The schema must be a map of type names.'
		else if (!entries) {
			this.problem =
				'The file is not plain block YAML (a flow map, a list, or several documents), so saving here would rewrite all of it.'
		} else {
			this.raw = raw
			this.entries = entries
			this.base = new Map(entries.map((e) => [e.name, text.slice(e.start, e.end)]))
		}
	}

	types = () => Object.keys(this.raw).filter((k) => !RESERVED.includes(k))
	kinds = () => Object.keys(this.def('kinds'))
	def = (name: string): Raw => (isObject(this.raw[name]) ? this.raw[name] : {})
	editable = (name: string) =>
		!this.problem && (this.entries.find((e) => e.name === name)?.editable ?? true)

	/** Schema errors for one entry, without the `name: ` prefix. */
	errors(name: string): string[] {
		const prefix = `${name}: `
		return parseSchema(this.raw)
			.errors.filter((e) => e.startsWith(prefix))
			.map((e) => e.slice(prefix.length))
	}

	/** Fields of a type or `common`; for `kinds`, the kinds themselves. */
	box(name: string): Raw {
		const d = this.def(name)
		return name === 'kinds' ? d : isObject(d.fields) ? d.fields : {}
	}

	form(name: string, field: string): FieldForm | null {
		return toForm(this.box(name)[field], this.kinds())
	}

	/** Change one entry, then save it after a pause. */
	// fallow-ignore-next-line complexity -- Obsidian UI glue; tests cover src/core only
	async change(name: string, mutate: (def: Raw) => void): Promise<boolean> {
		if (!this.editable(name)) {
			new Notice(`\`${name}\` uses YAML anchors or aliases; edit it in the schema file.`)
			return false
		}
		const entry = this.entries.find((e) => e.name === name)
		if (entry?.comments && !this.confirmed.has(name)) {
			const ok = await confirm(
				this.app,
				`Edit ${name} here?`,
				`Saving rewrites the \`${name}\` entry in ${this.path()}, and the comments inside it are removed. The rest of the file stays as it is.`,
				'Edit'
			)
			if (!ok) {
				this.onChange() // put the control back
				return false
			}
			this.confirmed.add(name)
		}
		if (!isObject(this.raw[name])) this.raw[name] = {}
		mutate(this.raw[name] as Raw)
		window.clearTimeout(this.timers.get(name))
		this.timers.set(
			name,
			window.setTimeout(() => void this.save(name), SAVE_DELAY)
		)
		return true
	}

	/** Change the fields of a type (or the kinds map). */
	changeBox(name: string, mutate: (box: Raw) => void): Promise<boolean> {
		return this.change(name, (d) => {
			if (name === 'kinds') return mutate(d)
			if (!isObject(d.fields)) d.fields = {}
			mutate(d.fields as Raw)
		})
	}

	changeField(name: string, field: string, edit: (form: FieldForm) => void): Promise<boolean> {
		return this.changeBox(name, (box) => {
			const form = toForm(box[field], this.kinds())
			if (!form) return
			edit(form)
			box[field] = fromForm(form)
		})
	}

	async remove(name: string): Promise<void> {
		if (!this.editable(name)) {
			new Notice(`\`${name}\` uses YAML anchors or aliases; delete it in the schema file.`)
			return
		}
		const ok = await confirm(
			this.app,
			`Delete ${name}?`,
			`This removes the \`${name}\` entry from ${this.path()}. Notes keep their properties.`,
			'Delete'
		)
		if (!ok) return
		delete this.raw[name]
		window.clearTimeout(this.timers.get(name))
		await this.save(name)
	}

	/** Write pending changes now (the settings tab is closing). */
	async flush(): Promise<void> {
		for (const name of [...this.timers.keys()]) {
			window.clearTimeout(this.timers.get(name))
			await this.save(name)
		}
	}

	/**
	 * Rewrite one entry. If the file's copy of it changed since it was read (by hand, by a
	 * script, by sync), nothing is written: the page reloads instead.
	 */
	// fallow-ignore-next-line complexity -- Obsidian UI glue; tests cover src/core only
	private async save(name: string): Promise<void> {
		this.timers.delete(name)
		const value = this.raw[name]
		const block = value === undefined ? null : foldLists(stringifyYaml({ [name]: value }))
		let conflict = false
		try {
			const file = this.file
			if (!file) {
				if (block !== null) await this.app.vault.create(normalizePath(this.path()), block)
			} else {
				await this.app.vault.process(file, (text) => {
					const now = findEntries(text)?.find((e) => e.name === name)
					const current = now ? text.slice(now.start, now.end) : ''
					if (current !== (this.base.get(name) ?? '')) {
						conflict = true
						return text
					}
					return replaceEntry(text, name, block)
				})
			}
		} catch (e) {
			new Notice(`Couldn't save \`${name}\`: ${errorText(e)}`)
		}
		if (conflict) {
			new Notice(`\`${name}\` changed in the schema file. Reloaded it; make your change again.`)
		}
		this.signature = '' // always re-render after a save
		await this.load()
	}
}

// ---------- modals ----------

function confirm(app: App, title: string, text: string, cta: string): Promise<boolean> {
	return new Promise((resolve) => {
		let answer = false
		const modal = new Modal(app)
		modal.setTitle(title)
		modal.contentEl.createEl('p', { text })
		new Setting(modal.contentEl)
			.addButton((b) => b.setButtonText('Cancel').onClick(() => modal.close()))
			.addButton((b) =>
				b
					.setButtonText(cta)
					.setCta()
					.onClick(() => {
						answer = true
						modal.close()
					})
			)
		modal.onClose = () => resolve(answer)
		modal.open()
	})
}

/** Asks for a name; `check` returns a problem, or null when the name will do. */
function askName(
	app: App,
	title: string,
	check: (name: string) => string | null,
	done: (name: string) => void
) {
	const modal = new Modal(app)
	modal.setTitle(title)
	let value = ''
	const hint = modal.contentEl.createEl('p', { cls: 'setting-item-description' })
	const submit = () => {
		const name = value.trim()
		const problem = check(name)
		if (problem) return void hint.setText(problem)
		modal.close()
		done(name)
	}
	new Setting(modal.contentEl).setName('Name').addText((t) => {
		t.onChange((v) => (value = v))
		t.inputEl.addEventListener('keydown', (e) => {
			if (e.key === 'Enter') submit()
		})
		window.setTimeout(() => t.inputEl.focus(), 0)
	})
	new Setting(modal.contentEl).addButton((b) => b.setButtonText('Add').setCta().onClick(submit))
	modal.open()
}

const NAME = /^[^\s#:'"{}[\],&*!|>%@`?-][^:#]*$/
const nameProblem = (name: string, taken: string[]) => {
	if (!name) return 'Enter a name.'
	if (!NAME.test(name)) return 'Use a plain name: no leading dash or quote, no colon or #.'
	if (taken.includes(name)) return `\`${name}\` already exists.`
	return null
}

// ---------- control keys ----------

// Schema controls use JSON keys, routed here by the settings tab:
// ["t", entry, "extends" | "folder" | "strict" | "aliases"] and ["f", entry, field, prop].
export const isSchemaKey = (key: string) => key.startsWith('[')
const tkey = (name: string, prop: string) => JSON.stringify(['t', name, prop])
const fkey = (name: string, field: string, prop: string) => JSON.stringify(['f', name, field, prop])

const showDefault = (v: unknown) =>
	v === undefined ? '' : typeof v === 'string' ? v : stringifyYaml(v).trim()

export function getSchemaValue(s: SchemaStore, key: string): unknown {
	const [k, name, a, b] = JSON.parse(key) as string[]
	if (k === 't') return entryValue(s.def(name), a)
	const form = s.form(name, a)
	if (!form) return ''
	return b === 'default' ? showDefault(form.default) : formValue(form, b)
}

/** Returns true when the page's rows depend on the change (a kind switch), so it must re-render. */
export async function setSchemaValue(
	s: SchemaStore,
	key: string,
	value: unknown
): Promise<boolean> {
	const [k, name, a, b] = JSON.parse(key) as string[]
	const text = typeof value === 'string' ? value : ''
	if (k === 't') {
		await s.change(name, (d) => {
			if (a === 'aliases') {
				const aliases = aliasesFromText(text)
				if (Object.keys(aliases).length) d.aliases = aliases
				else delete d.aliases
			} else if (text.trim()) d[a] = text.trim()
			else delete d[a]
		})
		return false
	}
	await s.changeField(name, a, (f) => editForm(f, b, b === 'default' ? parseDefault(text) : value))
	return b === 'kind'
}

// YAML when it parses (5, true, [a, b]), else the text itself; empty clears it.
function parseDefault(text: string): unknown {
	if (!text.trim()) return undefined
	try {
		return parseYaml(text) as unknown
	} catch {
		return text
	}
}

// ---------- pages ----------

interface PageCtx {
	app: App
	path: string
	update: () => void
	createExample: () => Promise<void>
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

const problems = (errors: string[]): SettingDefinitionItem<string>[] =>
	errors.length ? [{ name: 'Problems', desc: errors.join(' ') }] : []

// fallow-ignore-next-line complexity -- Obsidian UI glue; tests cover src/core only
function fieldPage(
	s: SchemaStore,
	ctx: PageCtx,
	name: string,
	field: string
): SettingDefinitionItem<string> {
	const isKind = name === 'kinds'
	const form = s.form(name, field)
	const own = isKind ? `kind \`${field}\`: ` : `field \`${field}\`: `
	const errors = s
		.errors(name)
		.filter((e) => e.startsWith(own))
		.map((e) => e.slice(own.length))
	const kindIs = (kind: string) => () => s.form(name, field)?.kind === kind
	const kinds: Record<string, string> = {}
	for (const k of BUILTIN) kinds[k] = k
	for (const k of s.kinds()) if (!(isKind && k === field)) kinds[k] = `${k} (kind)`
	const types: Record<string, string> = { '': 'Any note' }
	for (const t of s.types()) types[t] = t

	const items: SettingDefinitionItem<string>[] = form
		? [
				...problems(errors),
				{
					name: 'Kind',
					control: { type: 'dropdown', key: fkey(name, field, 'kind'), options: kinds },
				},
				{
					name: 'List',
					desc: 'Holds several values of this kind.',
					control: { type: 'toggle', key: fkey(name, field, 'list') },
				},
				{
					name: 'Required',
					visible: !isKind,
					control: { type: 'toggle', key: fkey(name, field, 'required') },
				},
				{
					name: 'Default',
					desc: 'Offered when a required field is missing. YAML: 5, true, [a, b], or text.',
					visible: !isKind,
					control: { type: 'text', key: fkey(name, field, 'default') },
				},
				{
					name: 'Pattern',
					desc: 'A regular expression the whole value must match, e.g. 97[89]\\d{10}.',
					visible: kindIs('string'),
					control: { type: 'text', key: fkey(name, field, 'pattern'), placeholder: 'No pattern' },
				},
				{
					name: 'Minimum',
					visible: kindIs('number'),
					control: { type: 'text', key: fkey(name, field, 'min'), placeholder: 'None' },
				},
				{
					name: 'Maximum',
					visible: kindIs('number'),
					control: { type: 'text', key: fkey(name, field, 'max'), placeholder: 'None' },
				},
				{
					name: 'Allowed values',
					desc: 'One per line.',
					visible: kindIs('enum'),
					control: { type: 'textarea', key: fkey(name, field, 'values'), rows: 5 },
				},
				{
					name: 'Links to',
					desc: 'The type the linked note should have. Not checked yet.',
					visible: kindIs('link'),
					control: { type: 'dropdown', key: fkey(name, field, 'target'), options: types },
				},
			]
		: [
				{
					name: 'Edit this in the schema file',
					desc: `Its shape is more than this page can show: ${JSON.stringify(s.box(name)[field])}`,
				},
			]
	return {
		type: 'page',
		name: field,
		displayValue: describeForm(form),
		status: errors.length ? 'warning' : null,
		items,
	}
}

function fieldList(
	s: SchemaStore,
	ctx: PageCtx,
	name: string,
	heading: string
): SettingDefinitionItem<string> {
	const fields = Object.keys(s.box(name))
	const after = (p: Promise<boolean>) => void p.then((ok) => ok && ctx.update())
	return {
		type: 'list',
		heading,
		emptyState:
			name === 'kinds'
				? 'No kinds. A kind names a value shape to reuse, like latlng.'
				: 'No fields.',
		items: fields.map((f) => fieldPage(s, ctx, name, f)) as SettingGroupItem<string>[],
		addItem: {
			name: name === 'kinds' ? 'Add kind' : 'Add field',
			action: () =>
				askName(
					ctx.app,
					name === 'kinds' ? 'New kind' : 'New field',
					(n) =>
						nameProblem(n, Object.keys(s.box(name))) ??
						(name === 'kinds' && BUILTIN.includes(n) ? `\`${n}\` is a built-in kind.` : null),
					(n) => after(s.changeBox(name, (box) => (box[n] = 'string')))
				),
		},
		onDelete: (i) => after(s.changeBox(name, (box) => delete box[fields[i]])),
		onReorder: (from, to) =>
			after(
				s.changeBox(name, (box) => {
					const keys = Object.keys(box)
					const [moved] = keys.splice(from, 1)
					keys.splice(to, 0, moved)
					const copy = { ...box }
					for (const k of Object.keys(box)) delete box[k]
					for (const k of keys) box[k] = copy[k]
				})
			),
	}
}

// fallow-ignore-next-line complexity -- Obsidian UI glue; tests cover src/core only
function entryPage(s: SchemaStore, ctx: PageCtx, name: string): SettingDefinitionItem<string> {
	const isCommon = name === 'common'
	const errors = s.errors(name).filter((e) => !/^field `/.test(e))
	const fieldErrors = s.errors(name).length > errors.length
	const others: Record<string, string> = { '': 'None' }
	for (const t of s.types()) if (t !== name) others[t] = t
	const d = s.def(name)
	const summary = [
		typeof d.extends === 'string' ? `extends ${d.extends}` : '',
		typeof d.folder === 'string' ? d.folder : '',
		s.editable(name) ? plural(Object.keys(s.box(name)).length, 'field') : 'edit in the file',
	]
		.filter(Boolean)
		.join(' · ')

	const items: SettingDefinitionItem<string>[] = !s.editable(name)
		? [
				{
					name: 'Edit this in the schema file',
					desc: `\`${name}\` uses YAML anchors, aliases or merge keys, which saving here would break.`,
				},
			]
		: [
				...problems(errors),
				{
					name: 'Extends',
					desc: 'Inherit fields, aliases and strictness from another type. Its own fields win.',
					visible: !isCommon,
					control: { type: 'dropdown', key: tkey(name, 'extends'), options: others },
				},
				{
					name: 'Folder',
					desc: 'Untyped notes in this folder are offered this type.',
					visible: !isCommon,
					control: { type: 'folder', key: tkey(name, 'folder') },
				},
				{
					name: 'Strictness',
					desc: 'How to treat fields this type doesn’t declare.',
					visible: !isCommon,
					control: {
						type: 'dropdown',
						key: tkey(name, 'strict'),
						options: {
							'': 'Use the global setting',
							strict: 'Strict: errors',
							standard: 'Standard: hints',
							loose: 'Loose: ignored',
						},
					},
				},
				fieldList(s, ctx, name, 'Fields'),
				{
					name: 'Aliases',
					desc: 'Old property names that "Fix all safe" renames. One field per line: author: writer, by',
					control: { type: 'textarea', key: tkey(name, 'aliases'), rows: 3 },
				},
			]
	return {
		type: 'page',
		name: isCommon ? 'Common fields' : name,
		desc: isCommon ? 'Fields and aliases every typed note may have.' : undefined,
		displayValue: summary,
		status: errors.length || fieldErrors ? 'warning' : null,
		items,
	}
}

/** The "Schema editor" page of the settings tab. */
export function schemaPage(s: SchemaStore, ctx: PageCtx): SettingDefinitionItem<string> {
	const anyErrors = () => !!s.text && !s.problem && parseSchema(s.raw).errors.length > 0
	let items: SettingDefinitionItem<string>[]
	if (s.text === null) {
		items = [
			{
				name: 'No schema file',
				desc: `Nothing at ${ctx.path}. Create the example schema to start, or pick a file in the settings.`,
				action: () => void ctx.createExample(),
			},
		]
	} else if (s.problem) {
		items = [{ name: 'Edit the schema in its file', desc: s.problem }]
	} else {
		const types = s.types()
		items = [
			{
				name: 'How saving works',
				desc: `Changes are written to ${ctx.path}, one entry at a time. Comments and formatting in other entries are kept. An entry that uses YAML anchors stays read-only here, and an entry changed in the file since this page opened is reloaded, never overwritten.`,
			},
			{
				type: 'list',
				heading: 'Types',
				emptyState: 'No types yet.',
				items: types.map((t) => entryPage(s, ctx, t)) as SettingGroupItem<string>[],
				addItem: {
					name: 'Add type',
					action: () =>
						askName(
							ctx.app,
							'New type',
							(n) =>
								nameProblem(n, s.types()) ??
								(RESERVED.includes(n) ? `\`${n}\` is reserved.` : null),
							(n) => void s.change(n, () => {}).then((ok) => ok && ctx.update())
						),
				},
				onDelete: (i) => void s.remove(types[i]),
			},
			{
				type: 'group',
				heading: 'Shared',
				items: [entryPage(s, ctx, 'common') as SettingGroupItem<string>],
			},
			fieldList(s, ctx, 'kinds', 'Kinds'),
		]
	}
	return {
		type: 'page',
		name: 'Schema editor',
		desc: 'Types, fields and kinds, edited here and saved to the schema file.',
		displayValue: () => (s.text === null ? 'No schema file' : plural(s.types().length, 'type')),
		status: () => (anyErrors() ? 'warning' : null),
		items,
	}
}
