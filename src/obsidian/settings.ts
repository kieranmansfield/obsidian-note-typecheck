import {
	AbstractInputSuggest,
	App,
	PluginSettingTab,
	type Setting,
	type SettingDefinitionItem,
	type TFile,
} from 'obsidian'
import type { Strictness } from '../core/types'
import type NoteTypecheckPlugin from '../main'
import { getSchemaValue, isSchemaKey, schemaPage, setSchemaValue } from './schema-editor'

export interface Settings {
	schemaPath: string
	typeKeys: string[]
	strictness: Strictness
	ignore: string[]
	removeEmpty: boolean
	keepEmpty: string[]
	invalidTagFields: string[]
	invalidTagPrefix: string
	linksToBody: boolean
}

export const DEFAULT_SETTINGS: Settings = {
	schemaPath: 'typecheck-schema.yaml',
	typeKeys: ['type'],
	strictness: 'standard',
	ignore: [],
	removeEmpty: false,
	keepEmpty: [],
	invalidTagFields: [],
	invalidTagPrefix: 'invalid',
	linksToBody: false,
}

type Key = keyof Settings

const split = (text: string, sep: string) =>
	text
		.split(sep)
		.map((part) => part.trim())
		.filter(Boolean)

/** Text from a settings control -> stored value. Empty falls back to the default. */
const PARSE: { [K in Key]: (text: string) => Settings[K] } = {
	schemaPath: (t) => t.trim() || DEFAULT_SETTINGS.schemaPath,
	typeKeys: (t) => {
		const keys = [...new Set(split(t, ','))]
		return keys.length ? keys : DEFAULT_SETTINGS.typeKeys
	},
	strictness: (t) => t as Strictness,
	ignore: (t) => split(t, '\n'),
	removeEmpty: (t) => t === 'true',
	keepEmpty: (t) => [...new Set(split(t, ','))],
	invalidTagFields: (t) => [...new Set(split(t, ','))],
	linksToBody: (t) => t === 'true',
	invalidTagPrefix: (t) => t.trim().replace(/^#|\/+$/g, '') || DEFAULT_SETTINGS.invalidTagPrefix,
}

/** Every frontmatter property in the vault. ponytail: scans the metadata cache; no public API lists them. */
function vaultProperties(app: App): string[] {
	const names = new Set<string>()
	for (const file of app.vault.getMarkdownFiles()) {
		const fm = app.metadataCache.getFileCache(file)?.frontmatter ?? {}
		Object.keys(fm).forEach((key) => names.add(key))
	}
	return [...names].sort()
}

/** Suggests property names for the last entry of a comma-separated list. */
class PropertySuggest extends AbstractInputSuggest<string> {
	private names: string[] | null = null

	constructor(
		app: App,
		private input: HTMLInputElement
	) {
		super(app, input)
	}

	protected getSuggestions(query: string): string[] {
		this.names ??= vaultProperties(this.app)
		const parts = query.split(',').map((p) => p.trim())
		const last = parts.pop()!.toLowerCase()
		return this.names.filter((n) => n.toLowerCase().includes(last) && !parts.includes(n))
	}

	renderSuggestion(name: string, el: HTMLElement): void {
		el.setText(name)
	}

	selectSuggestion(name: string): void {
		const parts = this.input.value.split(',').map((p) => p.trim())
		parts[parts.length - 1] = name
		this.setValue(parts.join(', '))
		this.input.dispatchEvent(new Event('input'))
		this.close()
	}
}

const extension =
	(...exts: string[]) =>
	(file: TFile) =>
		exts.includes(file.extension)

export class SettingsTab extends PluginSettingTab {
	constructor(
		app: App,
		private plugin: NoteTypecheckPlugin
	) {
		super(app, plugin)
	}

	getSettingDefinitions(): SettingDefinitionItem<string>[] {
		return [
			{
				name: 'Schema file',
				desc: 'Vault path of the YAML file that defines your note types.',
				control: {
					type: 'file',
					key: 'schemaPath',
					placeholder: DEFAULT_SETTINGS.schemaPath,
					filter: extension('yaml', 'yml'),
				},
			},
			schemaPage(this.plugin.schema, {
				app: this.app,
				path: this.plugin.settings.schemaPath,
				update: () => this.update(),
				createExample: () => this.plugin.createExampleSchema(),
			}),
			{
				name: 'Type properties',
				desc: 'Frontmatter properties that name a note’s types, comma-separated. The first is the note’s own type; others (e.g. format) add any schema type their value names.',
				render: (setting) => this.propertyList(setting, 'typeKeys', 'type, format'),
			},
			{
				name: 'Strictness',
				desc: 'How to treat fields a type does not declare. A type can override this with `strict:` in the schema.',
				control: {
					type: 'dropdown',
					key: 'strictness',
					options: {
						strict: 'Strict: unknown fields are errors',
						standard: 'Standard: unknown fields are hints',
						loose: 'Loose: ignore unknown fields',
					},
				},
			},
			{
				name: 'Ignore',
				desc: 'Paths to skip, one glob per line (e.g. Archive or **/Templates). Dot-folders are always skipped.',
				control: { type: 'textarea', key: 'ignore', rows: 4 },
			},
			{
				name: 'Remove empty properties',
				desc: 'Offer to delete properties with no value (empty, blank or an empty list) as safe fixes.',
				control: { type: 'toggle', key: 'removeEmpty' },
			},
			{
				name: 'Keep these empty properties',
				desc: 'Comma-separated. For properties another plugin writes empty on purpose, such as tasks.',
				render: (setting) => this.propertyList(setting, 'keepEmpty', 'tasks, tasks-completed'),
			},
			{
				name: 'Move invalid values to tags',
				desc: 'Comma-separated properties. In these, a value not in the field’s allowed list (enum) moves to a tag as a safe fix: status: new-source becomes #invalid/status/new-source. Empty: off.',
				render: (setting) => this.propertyList(setting, 'invalidTagFields', 'status'),
			},
			{
				name: 'Invalid value tag',
				desc: 'The tag group for moved values.',
				control: { type: 'text', key: 'invalidTagPrefix', placeholder: 'invalid' },
			},
			{
				name: 'Move invalid links to the note body',
				desc: 'A property holding only links or URLs, where its field takes neither, moves below the frontmatter as a line like description: [[A]], [[B]], as a safe fix.',
				control: { type: 'toggle', key: 'linksToBody' },
			},
		]
	}

	/** A comma-separated list of property names, with suggestions. */
	private propertyList(
		setting: Setting,
		key: 'typeKeys' | 'keepEmpty' | 'invalidTagFields',
		placeholder: string
	) {
		setting.addText((text) => {
			text
				.setPlaceholder(placeholder)
				.setValue(this.plugin.settings[key].join(', '))
				.onChange((v) => this.setControlValue(key, v))
			new PropertySuggest(this.app, text.inputEl)
		})
	}

	getControlValue(key: string): unknown {
		if (isSchemaKey(key)) return getSchemaValue(this.plugin.schema, key)
		const value = this.plugin.settings[key as Key]
		return Array.isArray(value) ? value.join(key === 'ignore' ? '\n' : ', ') : value
	}

	// fallow-ignore-next-line complexity -- Obsidian UI glue; tests cover src/core only
	async setControlValue(key: string, value: unknown): Promise<void> {
		if (isSchemaKey(key)) {
			if (await setSchemaValue(this.plugin.schema, key, value)) this.update()
			return
		}
		if (!Object.prototype.hasOwnProperty.call(PARSE, key)) return
		const settings = this.plugin.settings as Record<Key, unknown>
		settings[key as Key] = PARSE[key as Key](String(value))
		await this.plugin.saveSettings()
		if (key === 'schemaPath') await this.plugin.schema.load()
	}

	hide(): void {
		void this.plugin.schema.flush()
		super.hide()
	}
}
