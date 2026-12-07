import { type App, normalizePath, Notice } from 'obsidian'
import { parseLegacySchema } from '../core/convert'
import {
	parseSchemaFiles,
	SCHEMA_FILES,
	type SchemaFile,
	type SchemaFiles,
	type SchemaResult,
} from '../core/schema'
import { type RenameEdit, renameReferences } from '../core/schema-edit'
import { confirm } from './editor-ui'
import { YamlStore } from './yaml-store'

const FILES = Object.keys(SCHEMA_FILES) as SchemaFile[]
const list = (edits: RenameEdit[]) =>
	edits.map((e) => `${SCHEMA_FILES[e.file]}: ${e.entry}`).join(', ')
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))

/**
 * The schema: a folder of three files (value types, properties, objects), or, until it is
 * converted, the old single file. The folder wins when both exist.
 */
export class SchemaFolder {
	readonly stores: Record<SchemaFile, YamlStore>
	readonly legacy: YamlStore
	private cached: SchemaResult | null = null
	onChange: () => void = () => {}

	constructor(
		private app: App,
		readonly folder: () => string,
		legacyPath: () => string
	) {
		const at = (file: SchemaFile) => () => normalizePath(`${this.folder()}/${SCHEMA_FILES[file]}`)
		this.stores = {
			valueTypes: new YamlStore(app, at('valueTypes')),
			properties: new YamlStore(app, at('properties')),
			objects: new YamlStore(app, at('objects')),
		}
		this.legacy = new YamlStore(app, legacyPath)
		for (const store of this.all()) {
			store.onChange = () => {
				this.cached = null
				this.onChange()
			}
		}
	}

	private all = () => [...FILES.map((f) => this.stores[f]), this.legacy]

	mode(): 'folder' | 'legacy' | 'none' {
		if (this.folder().trim() && FILES.some((f) => this.stores[f].text !== null)) return 'folder'
		return this.legacy.text !== null ? 'legacy' : 'none'
	}

	/** Every path whose change means a reload. */
	paths = () => this.all().map((s) => normalizePath(s.path()))

	files = (): SchemaFiles => ({
		valueTypes: this.stores.valueTypes.raw,
		properties: this.stores.properties.raw,
		objects: this.stores.objects.raw,
	})

	/** Why the schema can't be read at all: a file that isn't valid YAML. */
	invalid(): string | null {
		const stores = this.mode() === 'legacy' ? [this.legacy] : FILES.map((f) => this.stores[f])
		return stores.find((s) => s.invalid)?.invalid ?? null
	}

	result(): SchemaResult {
		this.cached ??=
			this.mode() === 'legacy' ? parseLegacySchema(this.legacy.raw) : parseSchemaFiles(this.files())
		return this.cached
	}

	/** Schema errors for one entry of one file, without the `file: entry: ` prefix. */
	errors(file: SchemaFile, entry: string): string[] {
		const prefix = `${SCHEMA_FILES[file]}: ${entry}: `
		return this.result()
			.errors.filter((e) => e.startsWith(prefix))
			.map((e) => e.slice(prefix.length))
	}

	async change(
		file: SchemaFile,
		name: string,
		edit: (value: unknown) => unknown
	): Promise<boolean> {
		const ok = await this.stores[file].change(name, edit)
		this.cached = null
		return ok
	}

	async load(): Promise<void> {
		await Promise.all(this.all().map((s) => s.load()))
	}

	async flush(): Promise<void> {
		for (const store of this.all()) await store.flush()
	}

	/**
	 * Rename a value type or property, and every entry that refers to it, after one confirm.
	 * Refused when the name is taken or a referring entry uses YAML anchors.
	 */
	// fallow-ignore-next-line complexity -- Obsidian UI glue; tests cover src/core only
	async rename(layer: 'valueTypes' | 'properties', from: string, to: string): Promise<boolean> {
		let edits: RenameEdit[]
		try {
			edits = renameReferences(this.files(), layer, from, to)
		} catch (e) {
			new Notice(errorText(e))
			return false
		}
		const blocked = edits.filter((e) => !this.stores[e.file].editable(e.entry))
		if (blocked.length) {
			new Notice(
				`Can't rename \`${from}\`: these use YAML anchors, so edit them in the file: ${list(blocked)}.`
			)
			return false
		}
		const ok = await confirm(
			this.app,
			`Rename ${from} to ${to}?`,
			`This rewrites ${list(edits)}. Comments inside those entries are removed.`,
			'Rename'
		)
		if (!ok) return false
		for (const e of edits) {
			const store = this.stores[e.file]
			if (e.name !== e.entry) await store.renameEntry(e.entry, e.name, e.value)
			else await store.change(e.entry, () => e.value, true)
		}
		await this.flush()
		this.cached = null
		return true
	}
}
