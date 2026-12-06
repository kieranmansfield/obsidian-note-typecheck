import { App, PluginSettingTab, type SettingDefinitionItem } from 'obsidian'
import type { Strictness } from '../core/types'
import type NoteTypecheckPlugin from '../main'

export interface Settings {
	schemaPath: string
	typeKey: string
	strictness: Strictness
	ignore: string[]
	reportPath: string
}

export const DEFAULT_SETTINGS: Settings = {
	schemaPath: 'typecheck-schema.yaml',
	typeKey: 'type',
	strictness: 'standard',
	ignore: [],
	reportPath: 'Typecheck report.md',
}

type Key = keyof Settings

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
				name: 'Type property',
				desc: 'The frontmatter property that names a note’s type.',
				control: { type: 'text', key: 'typeKey', placeholder: DEFAULT_SETTINGS.typeKey },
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
		const s = this.plugin.settings
		return key === 'ignore' ? s.ignore.join('\n') : s[key as Key]
	}

	async setControlValue(key: string, value: unknown): Promise<void> {
		const s = this.plugin.settings
		const text = String(value)
		if (key === 'ignore') {
			s.ignore = text
				.split('\n')
				.map((l) => l.trim())
				.filter(Boolean)
		} else if (key === 'strictness') {
			s.strictness = text as Strictness
		} else if (key === 'schemaPath' || key === 'typeKey' || key === 'reportPath') {
			// empty falls back to the default rather than breaking every command
			s[key] = text.trim() || DEFAULT_SETTINGS[key]
		}
		await this.plugin.saveSettings()
	}
}
