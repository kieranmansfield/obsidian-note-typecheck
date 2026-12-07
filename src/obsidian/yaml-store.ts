// fallow-ignore-file unused-class-member -- the editor pages reach stores through SchemaFolder.stores[file]
import { type App, normalizePath, Notice, parseYaml, stringifyYaml } from 'obsidian'
import { type Entry, findEntries, foldLists, replaceEntry } from '../core/schema-edit'
import { confirm } from './editor-ui'

// One YAML file of the schema, edited one top-level entry at a time. The file stays the
// source of truth: each save rewrites only the entry that changed, and an entry changed in
// the file since it was read is reloaded, never overwritten.

type Raw = Record<string, unknown>
const SAVE_DELAY = 600

const isObject = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v)
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** `name: value` as YAML, with short lists written `[a, b]`. */
export const entryText = (name: string, value: unknown) =>
	foldLists(stringifyYaml({ [name]: value }))

export class YamlStore {
	text: string | null = null // null: no file
	raw: Raw = {}
	invalid: string | null = null // the YAML doesn't parse
	problem: string | null = null // why the file can't be edited here
	private entries: Entry[] = []
	private base = new Map<string, string>() // entry -> its block as last read
	private timers = new Map<string, number>()
	private confirmed = new Set<string>() // entries whose comments may be dropped
	private signature = ''
	onChange: () => void = () => {}

	constructor(
		private app: App,
		readonly path: () => string
	) {}

	private get file() {
		return this.app.vault.getFileByPath(normalizePath(this.path()))
	}

	/** Re-read the file. Calls onChange only when what it holds has changed. */
	async load(): Promise<void> {
		if (this.timers.size) return // a save is pending; it reloads when done
		const file = this.file
		this.read(file ? await this.app.vault.read(file) : null)
		const sig = JSON.stringify([this.text === null, this.problem, this.raw, this.entries])
		if (sig !== this.signature) {
			this.signature = sig
			this.onChange()
		}
	}

	// fallow-ignore-next-line complexity -- Obsidian UI glue; tests cover src/core only
	private read(text: string | null) {
		this.text = text
		this.invalid = this.problem = null
		this.raw = {}
		this.entries = []
		if (text === null) return
		let raw: unknown
		try {
			raw = parseYaml(text) ?? {}
		} catch (e) {
			this.invalid = this.problem = `${this.path()} isn't valid YAML: ${errorText(e)}`
			return
		}
		const entries = findEntries(text)
		if (!isObject(raw)) this.problem = `${this.path()} must be a map of names.`
		else if (!entries) {
			this.problem = `${this.path()} is not plain block YAML (a flow map, a list, or several documents), so saving here would rewrite all of it.`
		} else {
			this.raw = raw
			this.entries = entries
			this.base = new Map(entries.map((e) => [e.name, text.slice(e.start, e.end)]))
		}
	}

	names = () => Object.keys(this.raw)
	value = (name: string): unknown => this.raw[name]
	def = (name: string): Raw => {
		const v = this.raw[name]
		return isObject(v) ? v : {}
	}
	editable = (name: string) =>
		!this.problem && (this.entries.find((e) => e.name === name)?.editable ?? true)
	private hasComments = (name: string) =>
		this.entries.find((e) => e.name === name)?.comments === true

	/**
	 * Change one entry (or add it), then save it after a pause. `confirmed`: the caller has
	 * already asked about dropping comments.
	 */
	// fallow-ignore-next-line complexity -- Obsidian UI glue; tests cover src/core only
	async change(
		name: string,
		edit: (value: unknown) => unknown,
		confirmed = false
	): Promise<boolean> {
		if (!this.editable(name)) {
			new Notice(`\`${name}\` uses YAML anchors or aliases; edit it in ${this.path()}.`)
			return false
		}
		if (!confirmed && this.hasComments(name) && !this.confirmed.has(name)) {
			const ok = await confirm(
				this.app,
				`Edit ${name} here?`,
				`Saving rewrites the \`${name}\` entry in ${this.path()}, and the comments inside it are removed. The rest of the file stays as it is.`,
				'Edit'
			)
			if (!ok) {
				this.onChange() // put the control back
				return false
			}
		}
		this.confirmed.add(name)
		this.raw[name] = edit(this.raw[name])
		window.clearTimeout(this.timers.get(name))
		this.timers.set(
			name,
			window.setTimeout(() => void this.save(name), SAVE_DELAY)
		)
		return true
	}

	/** Rename an entry in place, saving now. */
	async renameEntry(from: string, to: string, value: unknown): Promise<void> {
		window.clearTimeout(this.timers.get(from))
		this.timers.delete(from)
		delete this.raw[from]
		this.raw[to] = value
		await this.save(from, to)
	}

	async remove(name: string): Promise<void> {
		if (!this.editable(name)) {
			new Notice(`\`${name}\` uses YAML anchors or aliases; delete it in ${this.path()}.`)
			return
		}
		const ok = await confirm(
			this.app,
			`Delete ${name}?`,
			`This removes the \`${name}\` entry from ${this.path()}. Notes keep their properties.`,
			'Delete'
		)
		if (!ok) return
		delete this.raw[name]
		window.clearTimeout(this.timers.get(name))
		await this.save(name)
	}

	/** Write pending changes now (the settings tab is closing). */
	async flush(): Promise<void> {
		for (const name of [...this.timers.keys()]) {
			window.clearTimeout(this.timers.get(name))
			await this.save(name)
		}
	}

	/**
	 * Rewrite one entry, as `as` (a rename). If the file's copy of it changed since it was
	 * read (by hand, by a script, by sync), nothing is written: the page reloads instead.
	 */
	// fallow-ignore-next-line complexity -- Obsidian UI glue; tests cover src/core only
	private async save(name: string, as = name): Promise<void> {
		this.timers.delete(name)
		const value = this.raw[as]
		const block = value === undefined ? null : entryText(as, value)
		let conflict = false
		try {
			const file = this.file
			if (!file) {
				if (block !== null) await this.app.vault.create(normalizePath(this.path()), block)
			} else {
				await this.app.vault.process(file, (text) => {
					const now = findEntries(text)?.find((e) => e.name === name)
					const current = now ? text.slice(now.start, now.end) : ''
					if (current !== (this.base.get(name) ?? '')) {
						conflict = true
						return text
					}
					return replaceEntry(text, name, block)
				})
			}
		} catch (e) {
			new Notice(`Couldn't save \`${as}\`: ${errorText(e)}`)
		}
		if (conflict) {
			new Notice(`\`${name}\` changed in ${this.path()}. Reloaded it; make your change again.`)
		}
		this.signature = '' // always re-render after a save
		await this.load()
	}
}
