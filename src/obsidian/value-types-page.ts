import type { SettingDefinitionItem, SettingGroupItem } from 'obsidian'
import { READY_MADE } from '../core/schema'
import { describeForm, fromForm } from '../core/schema-edit'
import {
	closedState,
	entryList,
	formOf,
	type Items,
	KIND_LABELS,
	key,
	type PageCtx,
	plural,
	problems,
	renameItem,
	shapeItems,
} from './editor-ui'
import type { SchemaFolder } from './schema-folder'

// value-types.yaml: reusable shapes (rating, latlng) that properties use by name.

const BUILT_IN = [...Object.values(KIND_LABELS), 'List']

const taken = (folder: SchemaFolder) => [
	...Object.keys(KIND_LABELS),
	'list',
	...folder.stores.valueTypes.names(),
]

function entryPage(folder: SchemaFolder, ctx: PageCtx, name: string): SettingGroupItem<string> {
	const store = folder.stores.valueTypes
	const form = formOf(folder, 'valueTypes', name)
	const errors = folder.errors('valueTypes', name)
	const items: Items = !store.editable(name)
		? [{ name: 'Edit this in its file', desc: `\`${name}\` uses YAML anchors or aliases.` }]
		: form
			? [
					...problems(errors),
					...shapeItems(folder, 'valueTypes', name, (p) => key('v', name, p)),
					renameItem(folder, ctx, 'valueTypes', name, () => taken(folder)),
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

/** Ready-made shapes not overridden in the file, each with "Copy to file". */
function readyMade(folder: SchemaFolder, ctx: PageCtx): SettingGroupItem<string>[] {
	const store = folder.stores.valueTypes
	return Object.entries(READY_MADE)
		.filter(([name]) => store.value(name) === undefined)
		.map(([name, spec]) => ({
			name,
			desc: `Ready-made: text matching ${spec.kind === 'string' ? spec.pattern : ''}. Copy it to the file to change it.`,
			action: () =>
				void folder
					.change('valueTypes', name, () =>
						fromForm({
							kind: 'string',
							list: false,
							required: false,
							pattern: spec.kind === 'string' ? spec.pattern : undefined,
							extra: {},
						})
					)
					.then((ok) => ok && ctx.update()),
		}))
}

/** The "Value types" page of the settings tab. */
export function valueTypesPage(folder: SchemaFolder, ctx: PageCtx): SettingDefinitionItem<string> {
	const store = folder.stores.valueTypes
	const names = store.names()
	const closed = closedState(folder, ctx, 'valueTypes')
	const items: Items = closed ?? [
		{
			name: 'What value types are',
			desc: `Shapes to reuse by name, like rating or latlng. A property uses one; change it here and every property using it follows. Saved to ${store.path()}.`,
		},
		{
			type: 'group',
			heading: 'Built in',
			items: [{ name: BUILT_IN.join(', '), desc: 'Always available, and can’t be changed.' }],
		},
		{ type: 'group', heading: 'Ready-made', items: readyMade(folder, ctx) },
		entryList(folder, ctx, 'valueTypes', {
			heading: 'Your value types',
			what: 'value type',
			names,
			page: (n) => entryPage(folder, ctx, n),
			taken: () => taken(folder),
			blank: 'string',
		}),
	]
	return {
		type: 'page',
		name: 'Value types',
		desc: 'Reusable shapes, such as rating or latlng.',
		displayValue: () =>
			folder.mode() === 'folder' ? plural(store.names().length, 'value type') : '',
		items,
	}
}
