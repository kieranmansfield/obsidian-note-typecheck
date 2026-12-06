import { App, PluginSettingTab, type SettingDefinitionItem } from 'obsidian'
import type { Strictness } from '../core/types'
import type NoteTypecheckPlugin from '../main'

export interface Settings {
	schemaPath: string
	typeKeys: string[]
	strictness: Strictness
	ignore: string[]
	reportPath: string
}

export const DEFAULT_SETTINGS: Settings = {
	schemaPath: 'typecheck-schema.yaml',
	typeKeys: ['type'],
	strictness: 'standard',
	ignore: [],
	reportPath: 'Typecheck report.md',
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
	reportPath: (t) => t.trim() || DEFAULT_SETTINGS.reportPath,
	typeKeys: (t) => {
		const keys = [...new Set(split(t, ','))]
		return keys.length ? keys : DEFAULT_SETTINGS.typeKeys
	},
	strictness: (t) => t as Strictness,
	ignore: (t) => split(t, '\n'),
}

export class SettingsTab extends PluginSettingTab {
	constructor(
		app: App,
		private plugin: NoteTypecheckPlugin
	) {
		super(app, plugin)
	}

	getSettingDefinitions(): SettingDefinitionItem<Key>[] {
		return [
			{
				name: 'Schema file',
				desc: 'Vault path of the YAML file that defines your note types.',
				control: { type: 'text', key: 'schemaPath', placeholder: DEFAULT_SETTINGS.schemaPath },
			},
			{
				name: 'Type properties',
				desc: 'Frontmatter properties that name a note’s types, comma-separated. The first is the note’s own type; others (e.g. format) add any schema type their value names.',
				control: { type: 'text', key: 'typeKeys', placeholder: 'type, format' },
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
				name: 'Report note',
				desc: 'Where the check vault command writes its report.',
				control: { type: 'text', key: 'reportPath', placeholder: DEFAULT_SETTINGS.reportPath },
			},
		]
	}

	getControlValue(key: string): unknown {
		const value = this.plugin.settings[key as Key]
		return Array.isArray(value) ? value.join(key === 'ignore' ? '\n' : ', ') : value
	}

	async setControlValue(key: string, value: unknown): Promise<void> {
		if (!Object.prototype.hasOwnProperty.call(PARSE, key)) return
		const settings = this.plugin.settings as Record<Key, unknown>
		settings[key as Key] = PARSE[key as Key](String(value))
		await this.plugin.saveSettings()
	}
}
