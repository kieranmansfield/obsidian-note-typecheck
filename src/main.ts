import { Notice, normalizePath, Plugin, TFile } from 'obsidian'
import { checkNote } from './core/check'
import { fixSafe, insertBody } from './core/fixes'
import { isIgnored } from './core/ignore'
import { renderReport } from './core/report'
import { changeText, convertSchema } from './core/convert'
import { SCHEMA_FILES, type SchemaFile, type SchemaResult } from './core/schema'
import type { CheckOptions, Fix, Frontmatter, Registry } from './core/types'
import { fixPreview, type PlannedFix, type Preview, PreviewModal } from './obsidian/fix-modal'
import {
	type PropertyType,
	propertyTypes,
	type TypeChange,
	typeChanges,
} from './core/property-types'
import { REPORT_VIEW, type Report, ReportView } from './obsidian/report-view'
import { SchemaFolder } from './obsidian/schema-folder'
import { entryText } from './obsidian/yaml-store'
import { DEFAULT_SETTINGS, type Settings, SettingsTab } from './obsidian/settings'

const EXAMPLE: Record<SchemaFile, string> = {
	valueTypes: `# Value types: reusable shapes for property values.
# Ready-made, no entry needed: email, url, phone, latlng.

rating: { number: [1, 5] }
reading-status: { enum: [to-read, reading, done] }
`,
	properties: `# Properties: each one defined once, and checked on every note it appears on.

title: string
author:
  link: person
  aliases: [writer, by] # old names, renamed by "Fix all safe problems"
status: { reading-status: true, default: to-read }
rating: rating
started: date
born: date
website: url
`,
	objects: `# Objects: kinds of note. A note says which with \`type: book\`.

book:
  folder: Books # suggests this object for untyped notes here
  properties: [title, author, status, rating, started]
  required: [author, status]

person:
  folder: People
  properties: [title, born, website]
`,
}

const FILES = Object.keys(SCHEMA_FILES) as SchemaFile[]

/** The folder the old single file is in, or `Typecheck` when it sits at the vault root. */
const folderOf = (path: string) =>
	normalizePath(path).split('/').slice(0, -1).join('/') || 'Typecheck'

export default class NoteTypecheckPlugin extends Plugin {
	settings: Settings = DEFAULT_SETTINGS
	report: Report | null = null

	schema = new SchemaFolder(
		this.app,
		() => this.settings.schemaFolder,
		() => this.settings.schemaPath
	)

	async onload(): Promise<void> {
		await this.loadSettings()
		const tab = new SettingsTab(this.app, this)
		this.addSettingTab(tab)
		// The settings pages mirror the schema files, including edits made outside them.
		this.schema.onChange = () => tab.update()
		const isSchema = (path: string) => this.schema.paths().includes(path)
		const reload = (path: string) => {
			if (isSchema(path)) void this.schema.load()
		}
		this.app.workspace.onLayoutReady(() => {
			void this.schema.load()
			this.registerEvent(this.app.vault.on('modify', (f) => reload(f.path)))
			this.registerEvent(this.app.vault.on('create', (f) => reload(f.path)))
			this.registerEvent(this.app.vault.on('delete', (f) => reload(f.path)))
			this.registerEvent(this.app.vault.on('rename', (f, old) => (reload(f.path), reload(old))))
		})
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
			id: 'set-property-types',
			name: 'Set property types from schema',
			callback: () => this.setPropertyTypes(),
		})
		this.addCommand({
			id: 'convert-schema',
			name: 'Convert schema to folder',
			callback: () => this.convertSchema(),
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
		const { typeKeys, strictness, removeEmpty, keepEmpty, invalidTagFields, linksToBody } =
			this.settings
		const invalidTag = { prefix: this.settings.invalidTagPrefix, fields: invalidTagFields }
		return { typeKeys, strictness, removeEmpty, keepEmpty, invalidTag, linksToBody }
	}

	private async loadSchema(): Promise<SchemaResult | null> {
		await this.schema.load()
		if (this.schema.mode() === 'none') {
			new Notice('No schema. Set the schema folder in settings, or run "Create example schema".')
			return null
		}
		const invalid = this.schema.invalid()
		if (invalid) {
			new Notice(invalid)
			return null
		}
		return this.schema.result()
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
			new PreviewModal(this.app, fixPreview(plan), () =>
				this.applyFixes(plan, registry, onApplied)
			).open()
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
		for (const { file, fixes } of plan) {
			try {
				fixed.set(file.path, await this.fixNote(file, fixes, registry))
			} catch (e) {
				console.error(`Note Typecheck: could not fix ${file.path}`, e)
			}
		}
		const failed = plan.length - fixed.size
		new Notice(`Fixed ${fixed.size} notes` + (failed ? `; ${failed} failed (see console).` : '.'))
		await onApplied(fixed)
	}

	/** Applies one note's safe fixes; returns its new frontmatter. */
	private async fixNote(file: TFile, fixes: Fix[], registry: Registry): Promise<Frontmatter> {
		// Body first: if the frontmatter write then fails, moved values are duplicated, never lost.
		const lines = ([] as string[]).concat(...fixes.map((f) => f.patch.body ?? []))
		if (lines.length) await this.app.vault.process(file, (text) => insertBody(text, lines))
		let result: Frontmatter = {}
		// Re-derive fixes from the live frontmatter in case the note changed.
		await this.app.fileManager.processFrontMatter(file, (fm: Frontmatter) => {
			fixSafe(file.path, fm, registry, this.options)
			result = structuredClone(fm)
		})
		return result
	}

	// ponytail: no public API sets property types; Obsidian keeps them in
	// <config>/types.json and reloads it when the file changes.
	private get typesPath(): string {
		return normalizePath(`${this.app.vault.configDir}/types.json`)
	}

	private async readTypes(): Promise<{ types?: Record<string, string> }> {
		const { adapter } = this.app.vault
		if (!(await adapter.exists(this.typesPath))) return {}
		return JSON.parse(await adapter.read(this.typesPath)) as { types?: Record<string, string> }
	}

	private async currentTypes(): Promise<Record<string, string> | null> {
		try {
			return (await this.readTypes()).types ?? {}
		} catch (e) {
			new Notice(`Could not read ${this.typesPath}: ${errorText(e)}`)
			return null
		}
	}

	/** Sets each declared property's Obsidian type (List, Text, ...) so none is left on Automatic. */
	async setPropertyTypes(): Promise<void> {
		const schema = await this.loadSchema()
		if (!schema) return
		const types = propertyTypes(schema.registry)
		const current = await this.currentTypes()
		if (!current) return
		const changes = typeChanges(types, current)
		if (!changes.length) new Notice('Property types already match the schema.')
		else
			new PreviewModal(this.app, typesPreview(changes), () =>
				this.writeTypes(types, changes.length)
			).open()
	}

	private async writeTypes(types: Record<string, PropertyType>, count: number): Promise<void> {
		try {
			// Re-read: Obsidian may have changed it since the preview.
			const data = await this.readTypes()
			data.types = { ...data.types, ...types }
			await this.app.vault.adapter.write(this.typesPath, JSON.stringify(data, null, 2))
			new Notice(`Set ${count} property types.`)
		} catch (e) {
			new Notice(`Could not write ${this.typesPath}: ${errorText(e)}`)
		}
	}

	/** Writes the three files into `folder`, then makes it the schema folder. */
	// fallow-ignore-next-line complexity -- Obsidian UI glue; tests cover src/core only
	private async writeSchemaFolder(
		folder: string,
		texts: Record<SchemaFile, string>
	): Promise<void> {
		const paths = FILES.map((f) => normalizePath(`${folder}/${SCHEMA_FILES[f]}`))
		const taken = paths.filter((p) => this.app.vault.getAbstractFileByPath(p))
		if (taken.length) {
			new Notice(`Left unchanged: ${taken.join(', ')} already exist.`)
			return
		}
		try {
			if (!this.app.vault.getAbstractFileByPath(folder)) await this.app.vault.createFolder(folder)
			for (const [i, f] of FILES.entries()) await this.app.vault.create(paths[i], texts[f])
			this.settings.schemaFolder = folder
			await this.saveSettings()
			await this.schema.load()
			new Notice(`Created the schema in ${folder}.`)
		} catch (e) {
			new Notice(`Could not create the schema in ${folder}: ${errorText(e)}`)
		}
	}

	async createExampleSchema(): Promise<void> {
		await this.writeSchemaFolder(this.settings.schemaFolder || 'Typecheck', EXAMPLE)
	}

	/** Previews the old single file as three files, and writes them on confirm. */
	// fallow-ignore-next-line complexity -- Obsidian UI glue; tests cover src/core only
	async convertSchema(): Promise<void> {
		await this.schema.load()
		const old = this.schema.legacy
		if (old.text === null || old.invalid) {
			new Notice(old.invalid ?? `No single-file schema at ${old.path()}.`)
			return
		}
		const { files, changes, dropped } = convertSchema(old.raw)
		const texts = {} as Record<SchemaFile, string>
		for (const f of FILES) {
			texts[f] = Object.entries(files[f])
				.map(([name, value]) => entryText(name, value))
				.join('\n')
		}
		const folder = folderOf(old.path())
		const groups = [
			{ heading: 'Properties whose rules change', items: changes.map(changeText) },
			{ heading: 'Not carried over', items: dropped },
			...FILES.map((f) => ({ heading: SCHEMA_FILES[f], items: [texts[f] || '(empty)'] })),
		].filter((g) => g.items.length)
		new PreviewModal(
			this.app,
			{
				title: 'Convert schema to folder',
				summary: `Writes ${FILES.map((f) => SCHEMA_FILES[f]).join(', ')} into ${folder} and uses that folder from then on. ${old.path()} stays where it is. Comments in it are not carried over.`,
				groups,
			},
			() => this.writeSchemaFolder(folder, texts)
		).open()
	}
}

const TYPE_NAMES: Record<string, string> = {
	text: 'Text',
	multitext: 'List',
	number: 'Number',
	checkbox: 'Checkbox',
	date: 'Date',
	datetime: 'Date & time',
}

const typeName = (type: string | undefined) => (type ? (TYPE_NAMES[type] ?? type) : 'Automatic')

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))

function typesPreview(changes: TypeChange[]): Preview {
	return {
		title: 'Set property types',
		summary: `${changes.length} properties get the type their definition implies.`,
		groups: [
			{
				heading: 'Changes',
				items: changes.map((c) => `${c.property}: ${typeName(c.from)} → ${typeName(c.to)}`),
			},
		],
	}
}
