import { Notice, normalizePath, parseYaml, Plugin, TFile } from 'obsidian'
import { checkNote } from './core/check'
import { fixSafe } from './core/fixes'
import { isIgnored } from './core/ignore'
import { renderReport } from './core/report'
import { parseSchema } from './core/schema'
import type { CheckOptions, Frontmatter, Registry } from './core/types'
import { FixModal, type PlannedFix } from './obsidian/fix-modal'
import { REPORT_VIEW, type Report, ReportView } from './obsidian/report-view'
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
	report: Report | null = null

	async onload(): Promise<void> {
		await this.loadSettings()
		this.addSettingTab(new SettingsTab(this.app, this))
		this.registerView(REPORT_VIEW, (leaf) => new ReportView(leaf, this))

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
		const data = ((await this.loadData()) ?? {}) as Partial<Settings> & {
			typeKey?: string
			reportPath?: string
		}
		// 0.1.x stored a single `typeKey`
		if (!data.typeKeys && data.typeKey) data.typeKeys = [data.typeKey]
		delete data.typeKey
		delete data.reportPath // up to 0.4.x the report was a note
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
		return this.app.vault.getMarkdownFiles().filter((f) => !isIgnored(f.path, this.settings.ignore))
	}

	private frontmatter(file: TFile): Frontmatter | undefined {
		return this.app.metadataCache.getFileCache(file)?.frontmatter
	}

	async checkVault(): Promise<void> {
		const schema = await this.loadSchema()
		if (!schema) return
		this.buildReport(schema)
		await this.showReport()
	}

	/** `fixed`: frontmatter just written, which the metadata cache may not have caught up with. */
	private buildReport(
		schema: { registry: Registry; errors: string[] },
		fixed = new Map<string, Frontmatter>()
	): void {
		const notes = this.notes()
		const frontmatter = (f: TFile) => fixed.get(f.path) ?? this.frontmatter(f)
		const results = notes.map((f) => ({
			path: f.path,
			diagnostics: checkNote(
				{ path: f.path, frontmatter: frontmatter(f) },
				schema.registry,
				this.options
			),
		}))
		const safeFixes = notes.reduce(
			(n, f) =>
				n +
				fixSafe(f.path, structuredClone(frontmatter(f) ?? {}), schema.registry, this.options)
					.length,
			0
		)
		this.report = { markdown: renderReport(results, schema.errors, notes.length), safeFixes }
	}

	/** Opens the report tab, or reuses the one already open. */
	private async showReport(): Promise<void> {
		const { workspace } = this.app
		let leaf = workspace.getLeavesOfType(REPORT_VIEW)[0]
		if (!leaf) {
			leaf = workspace.getLeaf('tab')
			await leaf.setViewState({ type: REPORT_VIEW, active: true })
		}
		await workspace.revealLeaf(leaf)
		await this.refreshReportViews()
	}

	private async refreshReportViews(): Promise<void> {
		for (const leaf of this.app.workspace.getLeavesOfType(REPORT_VIEW)) {
			if (leaf.view instanceof ReportView) await leaf.view.render()
		}
	}

	async fixAllSafe(): Promise<void> {
		const schema = await this.loadSchema()
		if (!schema) return
		// Keep an existing report in step with the fixes.
		this.offerFixes(schema.registry, true, async (fixed) => {
			if (!this.report) return
			this.buildReport(schema, fixed)
			await this.refreshReportViews()
		})
	}

	/** Dry run of every safe fix, then a preview that applies them only on confirm. */
	private offerFixes(
		registry: Registry,
		noticeIfNone: boolean,
		onApplied: (fixed: Map<string, Frontmatter>) => Promise<void> = () => Promise.resolve()
	): void {
		const plan = this.planFixes(registry)
		if (plan.length) {
			new FixModal(this.app, plan, () => this.applyFixes(plan, registry, onApplied)).open()
		} else if (noticeIfNone) new Notice('No safe fixes to apply.')
	}

	private planFixes(registry: Registry): PlannedFix[] {
		const plan: PlannedFix[] = []
		for (const file of this.notes()) {
			// Dry run on a copy. structuredClone keeps Infinity/NaN, which JSON would turn into null.
			const copy = structuredClone(this.frontmatter(file) ?? {})
			const fixes = fixSafe(file.path, copy, registry, this.options)
			if (fixes.length) plan.push({ file, fixes })
		}
		return plan
	}

	private async applyFixes(
		plan: PlannedFix[],
		registry: Registry,
		onApplied: (fixed: Map<string, Frontmatter>) => Promise<void> = () => Promise.resolve()
	): Promise<void> {
		const fixed = new Map<string, Frontmatter>()
		for (const { file } of plan) {
			try {
				// Re-derive fixes from the live frontmatter in case the note changed.
				await this.app.fileManager.processFrontMatter(file, (fm: Frontmatter) => {
					fixSafe(file.path, fm, registry, this.options)
					fixed.set(file.path, structuredClone(fm))
				})
			} catch (e) {
				console.error(`Note Typecheck: could not fix ${file.path}`, e)
			}
		}
		const failed = plan.length - fixed.size
		new Notice(`Fixed ${fixed.size} notes` + (failed ? `; ${failed} failed (see console).` : '.'))
		await onApplied(fixed)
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
