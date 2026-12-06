import { Notice, normalizePath, parseYaml, Plugin, TFile } from 'obsidian'
import { checkNote } from './core/check'
import { fixSafe } from './core/fixes'
import { isIgnored } from './core/ignore'
import { renderReport } from './core/report'
import { parseSchema } from './core/schema'
import type { CheckOptions, Frontmatter, Registry } from './core/types'
import { FixModal, type PlannedFix } from './obsidian/fix-modal'
import { DEFAULT_SETTINGS, type Settings, SettingsTab } from './obsidian/settings'

const EXAMPLE_SCHEMA = `# Note Typecheck schema. Each top-level key is a type name.
# A note opts in with \`type: book\` in its frontmatter.

book:
  folder: Books              # suggests this type for untyped notes here
  fields:
    author:  { link: person, required: true }
    status:  { enum: [to-read, reading, done], default: to-read }
    rating:  { number: [1, 5] }
    started: { date: true }
    tags:    { list: string }
  aliases:
    author:  [writer, by]    # old names, renamed by "Fix all safe problems"
    started: [start_date]

person:
  folder: People
  fields:
    born: { date: true }
`

export default class NoteTypecheckPlugin extends Plugin {
	settings: Settings = DEFAULT_SETTINGS

	async onload(): Promise<void> {
		await this.loadSettings()
		this.addSettingTab(new SettingsTab(this.app, this))

		this.addCommand({
			id: 'check-vault',
			name: 'Check vault',
			callback: () => this.checkVault(),
		})
		this.addCommand({
			id: 'fix-all-safe',
			name: 'Fix all safe problems',
			callback: () => this.fixAllSafe(),
		})
		this.addCommand({
			id: 'create-example-schema',
			name: 'Create example schema',
			callback: () => this.createExampleSchema(),
		})
	}

	async loadSettings(): Promise<void> {
		const data = ((await this.loadData()) ?? {}) as Partial<Settings> & { typeKey?: string }
		// 0.1.x stored a single `typeKey`
		if (!data.typeKeys && data.typeKey) data.typeKeys = [data.typeKey]
		delete data.typeKey
		this.settings = { ...DEFAULT_SETTINGS, ...data }
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings)
	}

	private get options(): CheckOptions {
		return { typeKeys: this.settings.typeKeys, strictness: this.settings.strictness }
	}

	private async loadSchema(): Promise<{ registry: Registry; errors: string[] } | null> {
		const path = normalizePath(this.settings.schemaPath)
		const file = this.app.vault.getFileByPath(path)
		if (!file) {
			new Notice(`No schema at ${path}. Run "Create example schema" or set the path in settings.`)
			return null
		}
		let raw: unknown
		try {
			raw = parseYaml(await this.app.vault.cachedRead(file))
		} catch (e) {
			new Notice(`Schema ${path} is not valid YAML: ${e instanceof Error ? e.message : String(e)}`)
			return null
		}
		return parseSchema(raw)
	}

	private notes(): TFile[] {
		const report = normalizePath(this.settings.reportPath)
		return this.app.vault
			.getMarkdownFiles()
			.filter((f) => f.path !== report && !isIgnored(f.path, this.settings.ignore))
	}

	private frontmatter(file: TFile): Frontmatter | undefined {
		return this.app.metadataCache.getFileCache(file)?.frontmatter
	}

	async checkVault(): Promise<void> {
		const schema = await this.loadSchema()
		if (!schema) return
		const notes = this.notes()
		const results = notes.map((f) => ({
			path: f.path,
			diagnostics: checkNote(
				{ path: f.path, frontmatter: this.frontmatter(f) },
				schema.registry,
				this.options
			),
		}))
		const body = renderReport(results, schema.errors, notes.length)

		const path = normalizePath(this.settings.reportPath)
		try {
			let report = this.app.vault.getFileByPath(path)
			if (report) await this.app.vault.modify(report, body)
			else report = await this.app.vault.create(path, body)
			await this.app.workspace.getLeaf().openFile(report)
		} catch (e) {
			new Notice(`Could not write ${path}: ${e instanceof Error ? e.message : String(e)}`)
		}
	}

	async fixAllSafe(): Promise<void> {
		const schema = await this.loadSchema()
		if (!schema) return
		const { registry } = schema

		const plan: PlannedFix[] = []
		for (const file of this.notes()) {
			const fm = this.frontmatter(file)
			if (!fm) continue
			// Dry run on a copy. structuredClone keeps Infinity/NaN, which JSON would turn into null.
			const copy = structuredClone(fm)
			const fixes = fixSafe(file.path, copy, registry, this.options)
			if (fixes.length) plan.push({ file, fixes })
		}
		if (!plan.length) {
			new Notice('No safe fixes to apply.')
			return
		}

		new FixModal(this.app, plan, async () => {
			let failed = 0
			for (const { file } of plan) {
				try {
					// Re-derive fixes from the live frontmatter in case the note changed.
					await this.app.fileManager.processFrontMatter(file, (fm: Frontmatter) => {
						fixSafe(file.path, fm, registry, this.options)
					})
				} catch (e) {
					failed++
					console.error(`Note Typecheck: could not fix ${file.path}`, e)
				}
			}
			const done = plan.length - failed
			new Notice(
				failed ? `Fixed ${done} notes; ${failed} failed (see console).` : `Fixed ${done} notes.`
			)
		}).open()
	}

	async createExampleSchema(): Promise<void> {
		const path = normalizePath(this.settings.schemaPath)
		if (this.app.vault.getAbstractFileByPath(path)) {
			new Notice(`${path} already exists; left unchanged.`)
			return
		}
		try {
			await this.app.vault.create(path, EXAMPLE_SCHEMA)
			new Notice(`Created ${path}.`)
		} catch (e) {
			new Notice(`Could not create ${path}: ${e instanceof Error ? e.message : String(e)}`)
		}
	}
}
