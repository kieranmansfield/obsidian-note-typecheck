import type { SettingDefinitionItem, SettingGroupItem } from 'obsidian'
import { describeForm } from '../core/schema-edit'
import {
	closedState,
	entryList,
	formOf,
	type Items,
	key,
	type PageCtx,
	plural,
	problems,
	renameItem,
	shapeItems,
} from './editor-ui'
import type { SchemaFolder } from './schema-folder'

// properties.yaml: every property defined once, checked the same way on every note.

/** Objects whose `properties` list names `property`. */
function usedBy(folder: SchemaFolder, property: string): string[] {
	const objects = folder.stores.objects
	return objects.names().filter((o) => {
		const listed = objects.def(o).properties
		return Array.isArray(listed) && listed.includes(property)
	})
}

// fallow-ignore-next-line complexity -- Obsidian UI glue; tests cover src/core only
function entryPage(folder: SchemaFolder, ctx: PageCtx, name: string): SettingGroupItem<string> {
	const store = folder.stores.properties
	const form = formOf(folder, 'properties', name)
	const errors = folder.errors('properties', name)
	const k = (p: string) => key('p', name, p)
	const users = usedBy(folder, name)
	const items: Items = !store.editable(name)
		? [{ name: 'Edit this in its file', desc: `\`${name}\` uses YAML anchors or aliases.` }]
		: form
			? [
					...problems(errors),
					...shapeItems(folder, 'properties', name, k),
					{
						name: 'Default',
						desc: 'Offered when an object requires this property and a note lacks it. YAML: 5, true, [a, b], or text.',
						control: { type: 'text', key: k('default') },
					},
					{
						name: 'Aliases',
						desc: 'Old names, comma-separated. "Fix all safe" renames them to this property.',
						control: { type: 'text', key: k('aliases'), placeholder: 'None' },
					},
					{
						name: 'Used by',
						desc: users.length
							? users.join(', ')
							: 'No object lists it. It is still checked on every note.',
					},
					renameItem(folder, ctx, 'properties', name, () => store.names()),
				]
			: [
					...problems(errors),
					{
						name: 'Edit this in its file',
						desc: `Its shape is more than this page can show: ${JSON.stringify(store.value(name))}`,
					},
				]
	return {
		type: 'page',
		name,
		displayValue: describeForm(form),
		status: errors.length ? 'warning' : null,
		items,
	}
}

/** The "Properties" page of the settings tab. */
export function propertiesPage(folder: SchemaFolder, ctx: PageCtx): SettingDefinitionItem<string> {
	const store = folder.stores.properties
	const names = store.names()
	const items: Items = closedState(folder, ctx, 'properties') ?? [
		{
			name: 'What properties are',
			desc: `Each frontmatter property defined once, and checked the same way on every note that has it. Saved to ${store.path()}.`,
		},
		entryList(folder, ctx, 'properties', {
			heading: 'Properties',
			what: 'property',
			names,
			page: (n) => entryPage(folder, ctx, n),
			taken: () => store.names(),
			blank: 'string',
		}),
	]
	return {
		type: 'page',
		name: 'Properties',
		desc: 'Every property, defined once for the whole vault.',
		displayValue: () =>
			folder.mode() === 'folder' ? plural(store.names().length, 'property', 'properties') : '',
		items,
	}
}
