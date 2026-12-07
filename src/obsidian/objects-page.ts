import type { SettingDefinitionItem, SettingGroupItem } from 'obsidian'
import { SHARED } from '../core/schema'
import { describeForm, entryValue, whenFromText } from '../core/schema-edit'
import {
	closedState,
	entryList,
	formOf,
	type Items,
	key,
	type PageCtx,
	pickName,
	plural,
	problems,
} from './editor-ui'
import type { SchemaFolder } from './schema-folder'

// objects.yaml: note types (book, comic, place), each listing the properties it has.

type Raw = Record<string, unknown>

const listOf = (def: Raw, k: 'properties' | 'required') =>
	Array.isArray(def[k])
		? (def[k] as unknown[]).filter((p): p is string => typeof p === 'string')
		: []

/** Change one object's map; empty lists are dropped. */
function changeObject(folder: SchemaFolder, name: string, edit: (def: Raw) => void) {
	// fallow-ignore-next-line complexity -- Obsidian UI glue; tests cover src/core only
	return folder.change('objects', name, (v) => {
		const def: Raw =
			typeof v === 'object' && v !== null && !Array.isArray(v) ? { ...(v as Raw) } : {}
		edit(def)
		for (const k of ['properties', 'required'] as const) {
			if (Array.isArray(def[k]) && !(def[k] as unknown[]).length) delete def[k]
		}
		return def
	})
}

function propertyList(
	folder: SchemaFolder,
	ctx: PageCtx,
	name: string
): SettingDefinitionItem<string> {
	const listed = listOf(folder.stores.objects.def(name), 'properties')
	const after = (p: Promise<boolean>) => void p.then((ok) => ok && ctx.update())
	return {
		type: 'list',
		heading: 'Properties',
		emptyState: 'None listed.',
		items: listed.map((p) => ({
			name: p,
			desc: describeForm(formOf(folder, 'properties', p)),
			control: { type: 'toggle', key: key('or', name, p) },
		})),
		addItem: {
			name: 'Add property',
			action: () => {
				const have = listOf(folder.stores.objects.def(name), 'properties')
				const options = folder.stores.properties.names().filter((p) => !have.includes(p))
				void pickName(ctx.app, 'Property to add', options).then(
					(p) => p && after(changeObject(folder, name, (d) => (d.properties = [...have, p])))
				)
			},
		},
		onDelete: (i) =>
			after(
				changeObject(folder, name, (d) => {
					const gone = listed[i]
					d.properties = listOf(d, 'properties').filter((p) => p !== gone)
					d.required = listOf(d, 'required').filter((p) => p !== gone)
				})
			),
		onReorder: (from, to) =>
			after(
				changeObject(folder, name, (d) => {
					const list = listOf(d, 'properties')
					const [moved] = list.splice(from, 1)
					list.splice(to, 0, moved)
					d.properties = list
				})
			),
	}
}

// fallow-ignore-next-line complexity -- Obsidian UI glue; tests cover src/core only
function entryPage(folder: SchemaFolder, ctx: PageCtx, name: string): SettingGroupItem<string> {
	const store = folder.stores.objects
	const isShared = name === SHARED
	const errors = folder.errors('objects', name)
	const def = store.def(name)
	const others: Record<string, string> = { '': 'None' }
	for (const o of store.names()) if (o !== name && o !== SHARED) others[o] = o
	const count = plural(listOf(def, 'properties').length, 'property', 'properties')
	const summary = [typeof def.extends === 'string' ? `extends ${def.extends}` : '', count]
	const items: Items = !store.editable(name)
		? [{ name: 'Edit this in its file', desc: `\`${name}\` uses YAML anchors or aliases.` }]
		: [
				...problems(errors),
				{
					name: 'Extends',
					desc: 'Inherit properties, required ones and strictness from another object.',
					visible: !isShared,
					control: { type: 'dropdown', key: key('o', name, 'extends'), options: others },
				},
				{
					name: 'Folder',
					desc: 'Notes with no object in this folder are offered this one.',
					visible: !isShared,
					control: { type: 'folder', key: key('o', name, 'folder') },
				},
				{
					name: 'Strictness',
					desc: 'How to treat properties this object doesn’t list.',
					visible: !isShared,
					control: {
						type: 'dropdown',
						key: key('o', name, 'strict'),
						options: {
							'': 'Use the global setting',
							strict: 'Strict: errors',
							standard: 'Standard: hints',
							loose: 'Loose: ignored',
						},
					},
				},
				{
					name: 'When',
					desc: 'Applies to notes with these values, one property per line: franchise: Star Wars (Franchise). With Extends, only to notes that are already the parent.',
					visible: !isShared,
					control: { type: 'textarea', key: key('o', name, 'when'), rows: 3 },
				},
				propertyList(folder, ctx, name),
			]
	return {
		type: 'page',
		name: isShared ? 'Shared (every object)' : name,
		id: name,
		desc: isShared ? 'Properties every object has. The toggle marks one required.' : undefined,
		displayValue: summary.filter(Boolean).join(' · '),
		status: errors.length ? 'warning' : null,
		items,
	}
}

/** The "Objects" page of the settings tab. */
export function objectsPage(folder: SchemaFolder, ctx: PageCtx): SettingDefinitionItem<string> {
	const store = folder.stores.objects
	const names = store.names().filter((n) => n !== SHARED)
	const items: Items = closedState(folder, ctx, 'objects') ?? [
		{
			name: 'What objects are',
			desc: `Kinds of note, such as book or place. A note says which it is with an object property (type: book). An object lists its properties; the toggle beside one marks it required. Saved to ${store.path()}.`,
		},
		{ type: 'group', heading: 'Shared', items: [entryPage(folder, ctx, SHARED)] },
		entryList(folder, ctx, 'objects', {
			heading: 'Objects',
			what: 'object',
			names,
			page: (n) => entryPage(folder, ctx, n),
			taken: () => [...store.names(), SHARED],
			blank: {},
		}),
	]
	return {
		type: 'page',
		name: 'Objects',
		desc: 'Kinds of note, and the properties each has.',
		displayValue: () => (folder.mode() === 'folder' ? plural(names.length, 'object') : ''),
		items,
	}
}

/** `["o", object, prop]`: extends, folder or strict; `["or", object, property]`: required. */
export function getObject(folder: SchemaFolder, [k, name, prop]: string[]): unknown {
	const def = folder.stores.objects.def(name)
	return k === 'or' ? listOf(def, 'required').includes(prop) : entryValue(def, prop)
}

export async function setObject(
	folder: SchemaFolder,
	[k, name, prop]: string[],
	value: unknown
): Promise<void> {
	// fallow-ignore-next-line complexity -- Obsidian UI glue; tests cover src/core only
	await changeObject(folder, name, (d) => {
		if (k === 'or') {
			const required = listOf(d, 'required').filter((p) => p !== prop)
			d.required = value === true ? [...required, prop] : required
			return
		}
		const text = typeof value === 'string' ? value.trim() : ''
		const when = prop === 'when' ? whenFromText(text) : null
		if (when) {
			if (Object.keys(when).length) d.when = when
			else delete d.when
		} else if (text) d[prop] = text
		else delete d[prop]
	})
}
