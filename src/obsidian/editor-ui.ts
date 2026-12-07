import {
	type App,
	Modal,
	parseYaml,
	Setting,
	type SettingDefinitionItem,
	type SettingGroupItem,
	stringifyYaml,
	SuggestModal,
} from 'obsidian'
import { READY_MADE, type SchemaFile } from '../core/schema'
import { editForm, type FieldForm, formValue, fromForm, toForm } from '../core/schema-edit'
import type { SchemaFolder } from './schema-folder'

// What the three editor pages (value types, properties, objects) share.

export interface PageCtx {
	app: App
	update: () => void
	convert: () => Promise<void>
	createExample: () => Promise<void>
}

export type Items = SettingDefinitionItem<string>[]

// Controls on the editor pages use JSON keys: ["v" | "p" | "o", entry, prop], ["or", object, property].
export const isEditorKey = (key: string) => key.startsWith('[')
export const key = (...parts: string[]) => JSON.stringify(parts)
export const parseKey = (k: string) => JSON.parse(k) as string[]

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export const problems = (errors: string[]): Items =>
	errors.length ? [{ name: 'Problems', desc: errors.join(' ') }] : []

/** Rows in place of a page's entries when there is nothing to edit yet. */
// fallow-ignore-next-line complexity -- Obsidian UI glue; tests cover src/core only
export function closedState(folder: SchemaFolder, ctx: PageCtx, file: SchemaFile): Items | null {
	const mode = folder.mode()
	if (mode === 'legacy') {
		return [
			{
				name: 'Convert to edit',
				desc: 'Your schema is the old single file. Convert it to a schema folder to edit it here.',
				action: () => void ctx.convert(),
			},
		]
	}
	if (mode === 'none') {
		return [
			{
				name: 'Create example schema',
				desc: 'No schema yet. This writes three example files to start from.',
				action: () => void ctx.createExample(),
			},
		]
	}
	const problem = folder.stores[file].problem
	return problem ? [{ name: 'Edit this in its file', desc: problem }] : null
}

// ---------- value shapes, shared by value types and properties ----------

export const KIND_LABELS: Record<string, string> = {
	string: 'Text',
	number: 'Number',
	boolean: 'Checkbox',
	date: 'Date',
	link: 'Link',
	enum: 'One of',
}

/** Ready-made and file value types: the names a value shape can use besides the built-ins. */
const valueTypeNames = (folder: SchemaFolder) => [
	...new Set([...Object.keys(READY_MADE), ...folder.stores.valueTypes.names()]),
]

function kindOptions(folder: SchemaFolder, skip?: string): Record<string, string> {
	const options = { ...KIND_LABELS }
	for (const n of valueTypeNames(folder)) if (n !== skip) options[n] = n
	return options
}

export const formOf = (folder: SchemaFolder, file: SchemaFile, name: string): FieldForm | null =>
	toForm(folder.stores[file].value(name), valueTypeNames(folder))

/** Kind, list and the built-in kinds' limits, for the entry `name` of `file`. */
export function shapeItems(
	folder: SchemaFolder,
	file: SchemaFile,
	name: string,
	k: (prop: string) => string
): Items {
	const kindIs = (kind: string) => () => formOf(folder, file, name)?.kind === kind
	const objects: Record<string, string> = { '': 'Any note' }
	for (const o of folder.stores.objects.names()) objects[o] = o
	return [
		{
			name: file === 'valueTypes' ? 'Shape' : 'Value type',
			control: {
				type: 'dropdown',
				key: k('kind'),
				options: kindOptions(folder, file === 'valueTypes' ? name : undefined),
			},
		},
		{
			name: 'List',
			desc: 'Holds several values of this type.',
			control: { type: 'toggle', key: k('list') },
		},
		{
			name: 'Pattern',
			desc: 'A regular expression the whole value must match, e.g. 97[89]\\d{10}.',
			visible: kindIs('string'),
			control: { type: 'text', key: k('pattern'), placeholder: 'No pattern' },
		},
		{
			name: 'Minimum',
			visible: kindIs('number'),
			control: { type: 'text', key: k('min'), placeholder: 'None' },
		},
		{
			name: 'Maximum',
			visible: kindIs('number'),
			control: { type: 'text', key: k('max'), placeholder: 'None' },
		},
		{
			name: 'Allowed values',
			desc: 'One per line.',
			visible: kindIs('enum'),
			control: { type: 'textarea', key: k('values'), rows: 5 },
		},
		{
			name: 'Links to',
			desc: 'The object the linked note should be. Not checked yet.',
			visible: kindIs('link'),
			control: { type: 'dropdown', key: k('target'), options: objects },
		},
	]
}

const showDefault = (v: unknown) =>
	v === undefined ? '' : typeof v === 'string' ? v : stringifyYaml(v).trim()

// YAML when it parses (5, true, [a, b]), else the text itself; empty clears it.
function parseDefault(text: string): unknown {
	if (!text.trim()) return undefined
	try {
		return parseYaml(text) as unknown
	} catch {
		return text
	}
}

const aliasList = (f: FieldForm) =>
	Array.isArray(f.extra.aliases) ? (f.extra.aliases as unknown[]).map(String) : []

/** A shape control's value; `default` as YAML text, `aliases` comma-separated. */
// fallow-ignore-next-line complexity -- Obsidian UI glue; tests cover src/core only
export function getShape(folder: SchemaFolder, file: SchemaFile, name: string, prop: string) {
	const f = formOf(folder, file, name)
	if (!f) return ''
	if (prop === 'default') return showDefault(f.default)
	if (prop === 'aliases') return aliasList(f).join(', ')
	return formValue(f, prop)
}

/** Returns true when the page's rows depend on the change (a kind switch). */
export async function setShape(
	folder: SchemaFolder,
	file: SchemaFile,
	name: string,
	prop: string,
	value: unknown
): Promise<boolean> {
	const text = typeof value === 'string' ? value : ''
	const kinds = valueTypeNames(folder)
	// fallow-ignore-next-line complexity -- Obsidian UI glue; tests cover src/core only
	await folder.change(file, name, (v) => {
		const f = toForm(v, kinds)
		if (!f) return v
		if (prop === 'aliases') {
			const aliases = text
				.split(',')
				.map((a) => a.trim())
				.filter(Boolean)
			if (aliases.length) f.extra.aliases = aliases
			else delete f.extra.aliases
		} else editForm(f, prop, prop === 'default' ? parseDefault(text) : value)
		return fromForm(f)
	})
	return prop === 'kind'
}

// ---------- modals ----------

export function confirm(app: App, title: string, text: string, cta: string): Promise<boolean> {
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

const NAME = /^[^\s#:'"{}[\],&*!|>%@`?-][^:#]*$/

/** Why a new name won't do, or null. */
const nameProblem = (name: string, taken: string[]) => {
	if (!name) return 'Enter a name.'
	if (!NAME.test(name)) return 'Use a plain name: no leading dash or quote, no colon or #.'
	if (taken.includes(name)) return `\`${name}\` already exists.`
	return null
}

/** Asks for a name; `check` returns a problem, or null when the name will do. */
function askName(
	app: App,
	title: string,
	cta: string,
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
	new Setting(modal.contentEl).addButton((b) => b.setButtonText(cta).setCta().onClick(submit))
	modal.open()
}

class NamePicker extends SuggestModal<string> {
	chosen: string | null = null

	constructor(
		app: App,
		private names: string[],
		private done: (name: string | null) => void
	) {
		super(app)
	}

	getSuggestions(query: string): string[] {
		const q = query.toLowerCase()
		return this.names.filter((n) => n.toLowerCase().includes(q))
	}

	renderSuggestion(name: string, el: HTMLElement): void {
		el.setText(name)
	}

	onChooseSuggestion(name: string): void {
		this.chosen = name
	}

	onClose(): void {
		// Obsidian closes the modal before it reports the choice
		window.setTimeout(() => this.done(this.chosen), 0)
	}
}

/** One of `names`, or null when the picker is dismissed. */
export function pickName(app: App, title: string, names: string[]): Promise<string | null> {
	return new Promise((resolve) => {
		const picker = new NamePicker(app, names, resolve)
		picker.setPlaceholder(title)
		picker.open()
	})
}

/** Rename row for an entry page: rewrites the entry and every reference, after a confirm. */
export const renameItem = (
	folder: SchemaFolder,
	ctx: PageCtx,
	layer: 'valueTypes' | 'properties',
	name: string,
	taken: () => string[]
): SettingDefinitionItem<string> => ({
	name: 'Rename',
	desc: `Renames \`${name}\` here and everywhere it is used.`,
	action: () =>
		askName(
			ctx.app,
			`Rename ${name}`,
			'Rename',
			(n) => nameProblem(n, taken()),
			(n) => void folder.rename(layer, name, n).then((ok) => ok && ctx.update())
		),
})

/** A page's list of entries, with Add (asks a name) and Delete. */
export function entryList(
	folder: SchemaFolder,
	ctx: PageCtx,
	file: SchemaFile,
	o: {
		heading: string
		what: string // "value type"
		names: string[]
		page: (name: string) => SettingGroupItem<string>
		taken: () => string[]
		blank: unknown // a new entry's value
	}
): SettingDefinitionItem<string> {
	return {
		type: 'list',
		heading: o.heading,
		emptyState: 'None yet.',
		items: o.names.map(o.page),
		addItem: {
			name: `Add ${o.what}`,
			action: () =>
				askName(
					ctx.app,
					`New ${o.what}`,
					'Add',
					(n) => nameProblem(n, o.taken()),
					(n) => void folder.change(file, n, () => o.blank).then((ok) => ok && ctx.update())
				),
		},
		onDelete: (i) => void folder.stores[file].remove(o.names[i]),
	}
}
