# Value types, Properties, Objects Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Split the schema into three files (value types, properties, objects), each with its own settings editor, with one vault-wide definition per property checked on every note.

**Architecture:** The core keeps its internal model (`Registry`, `TypeDef`, `FieldDef`, `checkNote`) and gains `Registry.properties` and vault-wide `Registry.aliases`. A new parser builds that registry from the three files; the old single-file format is converted in memory by a converter that also writes the three files. The settings editor is split into three pages over a generic per-file YAML store. Internal names (`TypeDef`, `registry.types`) stay; only user-facing names change.

**Tech Stack:** TypeScript, Obsidian API 1.13+ declarative settings, Vitest with v8 coverage, fallow gate.

**Spec:** `docs/superpowers/specs/2026-12-07-value-types-properties-objects-design.md`

## Global Constraints

- `src/core/` has no `obsidian` imports; Vitest covers `src/core/` only.
- Frontmatter writes only through `app.fileManager.processFrontMatter`; schema files only through `vault.process` / `vault.create`.
- Mobile-safe: no Node APIs, no `innerHTML`, no runtime dependencies, no regex lookbehind.
- Tabs; Prettier: no semicolons, single quotes, width 100.
- File names, verbatim: `value-types.yaml`, `properties.yaml`, `objects.yaml`. Reserved object name: `shared`. Built-in value types: `string`, `number`, `boolean`, `date`, `enum`, `link`, `list`.
- Ready-made value types: `email`, `url`, `phone`, `latlng`; a file entry of the same name replaces them.
- UI labels for built-ins: Text, Number, Checkbox, Date, One of, Link, List. YAML keys unchanged.
- Run `pnpm test` before every commit: the fallow gate reads `coverage/coverage-final.json`. Obsidian glue that still trips CRAP gets `// fallow-ignore-next-line complexity -- Obsidian UI glue; tests cover src/core only`.

## Review Focus

1. A schema folder holding only some of the three files: missing files count as empty, no error. (Task 1 test `missing files are empty`.)
2. Both the folder and the old single file present: the folder wins, the old file is ignored. (Task 5 manual check, step 6.)
3. Renaming to a name that already exists, or where an anchored (read-only) entry refers to the old name: refused, nothing written. (Task 4 tests `refuses an existing name`, `lists read-only referrers`.)
4. A property whose name equals a value type or a built-in (`rating: rating`, `date: date`): separate namespaces, both work. (Task 1 test `property and value type may share a name`.)
5. An object listing a property that properties.yaml doesn't define: schema error, and notes of that object still check without throwing. (Task 2 test `undefined listed property`.)

---

### Task 1: Three-file parser

**Files:**

- Modify: `src/core/types.ts` (add `PropertyDef`; `Registry` gains `properties`, `aliases`, `shared` replaces `common`; `TypeDef.aliases` removed)
- Modify: `src/core/schema.ts` (export `parseSchemaFiles`, `READY_MADE`, `SCHEMA_FILES`; keep `parseKinds`, `parseField`, `resolveExtends` as the building blocks; remove the old top-level `parseSchema`)
- Test: `tests/schema-files.test.ts`

**Interfaces:**

- Produces:
  - `interface PropertyDef { spec: ValueSpec; default?: unknown; aliases: string[] }`
  - `interface Registry { types: Record<string, TypeDef>; shared?: TypeDef; properties: Record<string, PropertyDef>; aliases: Record<string, string> }` (aliases: old name -> property)
  - `TypeDef.fields[name] = { spec, required, default }`, taken from the property; inherited properties and `required` merged by `resolveExtends`.
  - `interface SchemaFiles { valueTypes: unknown; properties: unknown; objects: unknown }`, `type SchemaFile = keyof SchemaFiles`
  - `const SCHEMA_FILES: Record<SchemaFile, string>` = `{ valueTypes: 'value-types.yaml', properties: 'properties.yaml', objects: 'objects.yaml' }`
  - `const READY_MADE: Record<string, ValueSpec>`
  - `function parseSchemaFiles(files: SchemaFiles): SchemaResult`; errors read `<file name>: <entry>: <message>`, e.g. `objects.yaml: book: unknown property \`ratng\`.`

- [ ] **Step 1: Write the failing tests** in `tests/schema-files.test.ts`:

```ts
const files = (v: unknown, p: unknown, o: unknown) =>
	parseSchemaFiles({ valueTypes: v, properties: p, objects: o })

it('builds objects from properties', () => {
	const { registry, errors } = files(
		{ rating: { number: [0, 10] } },
		{ title: 'string', rating: 'rating', author: { link: 'person', aliases: ['writer'] } },
		{ book: { folder: 'Books', properties: ['title', 'rating', 'author'], required: ['title'] } }
	)
	expect(errors).toEqual([])
	expect(registry.types.book.fields.rating).toEqual({
		spec: { kind: 'number', min: 0, max: 10 },
		required: false,
	})
	expect(registry.types.book.fields.title.required).toBe(true)
	expect(registry.aliases).toEqual({ writer: 'author' })
})
it('missing files are empty', () => expect(files(undefined, null, undefined).errors).toEqual([]))
it('property and value type may share a name', () => {
	const r = files({ rating: { number: [0, 10] } }, { rating: 'rating', date: 'date' }, {})
	expect(r.errors).toEqual([])
	expect(r.registry.properties.date.spec).toEqual({ kind: 'date' })
})
it('ready-made value types, and a file entry replaces one', () => {
	expect(files({}, { mail: 'email' }, {}).registry.properties.mail.spec.kind).toBe('string')
	const own = files({ phone: { string: true, pattern: '\\d+' } }, { tel: 'phone' }, {})
	expect(own.registry.properties.tel.spec).toEqual({ kind: 'string', pattern: '\\d+' })
})
it('shared lists properties every object may have', () => {
	const r = files({}, { icon: 'string' }, { shared: { properties: ['icon'] } })
	expect(r.registry.shared?.fields.icon.spec).toEqual({ kind: 'string' })
})
it('extends inherits properties and required', () => {
	const r = files(
		{},
		{ title: 'string', upc: 'string' },
		{
			source: { properties: ['title'], required: ['title'] },
			comic: { extends: 'source', properties: ['upc'] },
		}
	)
	expect(Object.keys(r.registry.types.comic.fields)).toEqual(['title', 'upc'])
	expect(r.registry.types.comic.fields.title.required).toBe(true)
})
it('reports schema errors', () => {
	const r = files(
		{ string: { number: true } },
		{ a: 'nope', b: { string: true, required: true } },
		{ book: { properties: ['a', 'zzz'], required: ['title'] }, shared: { folder: 'X' } }
	)
	expect(r.errors).toEqual([
		'value-types.yaml: string: shadows a built-in kind.',
		'properties.yaml: a: unknown kind `nope`.',
		'properties.yaml: b: `required` belongs on objects, not properties.',
		'objects.yaml: book: unknown property `zzz`.',
		"objects.yaml: book: `required` lists `title`, which the object doesn't list.",
		'objects.yaml: shared: `folder` does not apply to shared.',
	])
})
it('an alias that is also a property is an error', () => {
	const r = files({}, { a: { string: true, aliases: ['b'] }, b: 'string' }, {})
	expect(r.errors).toEqual(['properties.yaml: a: alias `b` is also a property.'])
})
```

Also one test per ready-made pattern, via `checkValue(READY_MADE.x, v)`: email accepts `a@b.co`, rejects `a@b`, `a b@c.d`; url accepts `https://x.y/z`, rejects `x.y`; phone accepts `+44 (0)20 7946-0958`, rejects `12-34`; latlng accepts `51.5, -0.12` and `-90,180`, rejects `91, 0` and `0, 181`.

- [ ] **Step 2: Run** `pnpm exec vitest run tests/schema-files.test.ts`. Expected: FAIL, `parseSchemaFiles` not exported.

- [ ] **Step 3: Implement** in `src/core/schema.ts`. Order: value types (via `parseKinds`, ready-made first so a file entry overwrites), properties (`parseField` per entry, after removing `aliases` and rejecting `required`), objects (per entry: `extends`, `folder`, `strict`, `properties` list, `required` list; `shared` rejects `folder`, `strict`, `extends`), then `resolveExtends` merging parent `fields` (and `required` flags) into the child. Patterns, verbatim:
  - email `[^\s@]+@[^\s@]+\.[^\s@]+`
  - url `https?://\S+`
  - phone `(?=(?:\D*\d){7})[+\d\s().-]+`
  - latlng `-?(?:90(?:\.0+)?|[1-8]?\d(?:\.\d+)?),\s*-?(?:180(?:\.0+)?|(?:1[0-7]\d|[1-9]?\d)(?:\.\d+)?)`

- [ ] **Step 4: Run** `pnpm exec vitest run tests/schema-files.test.ts`. Expected: PASS. `pnpm typecheck` will fail in `check.ts`, `property-types.ts`, `main.ts` and the old tests: fixed in Tasks 2 and 3; commit after Task 3.

### Task 2: Checking properties on every note

**Files:**

- Modify: `src/core/check.ts` (`merge`, `checkPresent`, `checkNote`; remove `mergeFields` conflict logic and the `field-conflict` diagnostic)
- Modify: `src/core/property-types.ts` (`propertyTypes(registry): Record<string, PropertyType>` from `registry.properties`; no `conflicts`)
- Modify: `src/main.ts:278-340` (drop the "Left alone" group from `typesPreview`)
- Test: `tests/core.test.ts` (new `describe('properties on every note')`)

**Interfaces:**

- Consumes: `Registry.properties`, `Registry.aliases`, `Registry.shared` (Task 1).
- Produces: `checkNote(note, registry, options)` unchanged signature. Messages say "object": `Unknown object \`x\`.`, `\`key\` is not a property of \`book\`.`

- [ ] **Step 1: Write the failing tests:**

```ts
const reg = parseSchemaFiles({
	valueTypes: {},
	properties: {
		rating: { number: [0, 10] },
		author: { string: true, aliases: ['writer'] },
		title: 'string',
	},
	objects: { book: { strict: 'strict', properties: ['title'] }, place: { properties: ['ghost'] } },
}).registry
const opts = { typeKeys: ['type'], strictness: 'loose' } as const
const codes = (fm: Frontmatter) =>
	checkNote({ path: 'n.md', frontmatter: fm }, reg, opts).map((d) => d.code)

it('checks a defined property on an untyped note', () =>
	expect(codes({ rating: 15 })).toEqual(['invalid-value']))
it('ignores undefined properties on untyped notes', () =>
	expect(codes({ whatever: 1 })).toEqual([]))
it('renames aliases on any note', () => expect(codes({ writer: 'Ann' })).toEqual(['alias']))
it('an unlisted defined property is value-checked and reported by strictness', () =>
	expect(codes({ type: 'book', rating: 15 })).toEqual(['invalid-value', 'unknown-field']))
it('undefined listed property', () =>
	expect(codes({ type: 'place', ghost: 1 })).toEqual(['unknown-field']))
```

- [ ] **Step 2: Run** `pnpm exec vitest run tests/core.test.ts -t 'properties on every note'`. Expected: FAIL.

- [ ] **Step 3: Implement.** In `checkPresent`: alias -> `checkAlias`; field of the merged objects -> `checkField`; else a defined property -> `checkField` with `{ spec, required: false }` plus `checkUnknown` when the note has objects; else `checkUnknown` when it has objects, nothing otherwise. `checkNote` no longer returns early for untyped notes; it skips only `checkMissing` and unknown-field reporting. `Merged.aliases` is `registry.aliases`. Ignore globs, `type-ignore` and Obsidian's own keys behave as today.

- [ ] **Step 4: Run** the new tests. Expected: PASS.

### Task 3: Converter and the old format

**Files:**

- Create: `src/core/convert.ts`
- Modify: `tests/core.test.ts` (import `parseLegacySchema` in place of `parseSchema`; rewrite tests for per-type aliases, `common` and `field-conflict` to the new behaviour)
- Test: `tests/convert.test.ts`

**Interfaces:**

- Consumes: `parseSchemaFiles`, `parseField` (export it from `schema.ts`), `SchemaResult`.
- Produces:
  - `interface PropertyChange { property: string; objects: string[]; from: ValueSpec; to: ValueSpec }`
  - `interface Conversion { files: { valueTypes: Record<string, unknown>; properties: Record<string, unknown>; objects: Record<string, unknown> }; changes: PropertyChange[] }`
  - `function convertSchema(raw: unknown): Conversion`
  - `function parseLegacySchema(raw: unknown): SchemaResult` = `parseSchemaFiles(convertSchema(raw).files)`

- [ ] **Step 1: Write the failing tests** in `tests/convert.test.ts`:

```ts
const raw = {
	kinds: { rating: { number: [0, 10] } },
	common: { fields: { icon: 'string' } },
	source: {
		strict: 'loose',
		fields: { title: 'string', rating: 'rating', sources: { list: 'string', required: true } },
	},
	comic: {
		extends: 'source',
		fields: { rating: 'rating', upc: 'string' },
		aliases: { upc: ['barcode'] },
	},
	place: { folder: 'Places', fields: { rating: { number: [1, 5] } } },
}
it('splits a single-file schema into three', () => {
	const { files } = convertSchema(raw)
	expect(files.valueTypes).toEqual({ rating: { number: [0, 10] } })
	expect(files.properties).toEqual({
		icon: 'string',
		title: 'string',
		rating: 'rating',
		sources: { list: 'string' },
		upc: { string: true, aliases: ['barcode'] },
	})
	expect(files.objects).toEqual({
		shared: { properties: ['icon'] },
		source: { strict: 'loose', properties: ['title', 'rating', 'sources'], required: ['sources'] },
		comic: { extends: 'source', properties: ['rating', 'upc'] },
		place: { folder: 'Places', properties: ['rating'] },
	})
})
it('lists every property whose rules change', () =>
	expect(convertSchema(raw).changes).toEqual([
		{
			property: 'rating',
			objects: ['place'],
			from: { kind: 'number', min: 1, max: 5 },
			to: { kind: 'number', min: 0, max: 10 },
		},
	]))
it('a schema with no disagreements checks the same', () => {
	const old = {
		book: { fields: { title: { string: true, required: true }, n: { number: [0, 5] } } },
	}
	expect(parseLegacySchema(old).registry.types.book.fields).toEqual({
		title: { spec: { kind: 'string' }, required: true },
		n: { spec: { kind: 'number', min: 0, max: 5 }, required: false },
	})
})
```

The kept definition is the one the most objects use, ties to the first declared; `required` moves to the object; `{ string: true }` with nothing else becomes `'string'`; `aliases` from types and `common` move to their properties.

- [ ] **Step 2: Run** `pnpm exec vitest run tests/convert.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement `convertSchema`**, comparing field specs by `JSON.stringify(parseField(def, kinds, ignore)?.spec)`. Then switch `tests/core.test.ts` to `parseLegacySchema` and update the tests the spec changes (the 24 that mention `common`, `aliases` or `field-conflict`): per-type aliases become vault-wide, `field-conflict` assertions are removed, error prefixes become `<file name>: <entry>:`.

- [ ] **Step 4: Run** `pnpm test && pnpm typecheck`. Expected: all pass, no type errors.

- [ ] **Step 5: Commit** Tasks 1–3: `git add src/core tests && git commit -m "Parse value types, properties and objects from three files"`

### Task 4: Renaming across files

**Files:**

- Modify: `src/core/schema-edit.ts`
- Test: `tests/schema-edit.test.ts` (new `describe('renameReferences')`)

**Interfaces:**

- Produces:
  - `interface RenameEdit { file: SchemaFile; entry: string; name: string; value: unknown }` (`name` differs from `entry` only for the renamed entry itself)
  - `function renameReferences(files: SchemaFiles, layer: 'valueTypes' | 'properties', from: string, to: string): RenameEdit[]`, throwing `\`to\` already exists.`when`to` is taken.

- [ ] **Step 1: Write the failing tests:** renaming value type `rating` -> `score` edits the value-types entry itself, a value type using it (`{ list: 'rating' }`), and properties using it as shorthand (`'rating'`), as a key (`{ rating: true, default: 5 }`) and as a list item (`{ list: { rating: true } }`); renaming property `title` -> `name` edits the properties entry and every object's `properties` and `required`; `refuses an existing name` (throws); entries not referring to the old name are not in the result.

- [ ] **Step 2: Run** them. Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.

- [ ] **Step 5: Commit** `git commit -m "Rename value types and properties across schema files"`

### Task 5: Schema folder, stores and conversion

**Files:**

- Create: `src/obsidian/yaml-store.ts` (generic `YamlStore`, from today's `SchemaStore` without the schema-specific methods)
- Create: `src/obsidian/schema-folder.ts`
- Create: `src/obsidian/convert-modal.ts`
- Modify: `src/obsidian/settings.ts` (setting `schemaFolder`, default `''`; label "Object properties" for `typeKeys`; "Schema folder" control `type: 'folder'`)
- Modify: `src/main.ts` (load from folder or legacy file; reload on any of the four paths; command `convert-schema` "Convert schema to folder"; "Create example schema" writes three files into `Typecheck/` and sets the folder)
- Delete: `src/obsidian/schema-editor.ts` at the end of Task 6

**Interfaces:**

- Consumes: `parseSchemaFiles`, `SCHEMA_FILES`, `convertSchema`, `renameReferences`, `findEntries`, `replaceEntry`, `foldLists`.
- Produces:
  - `class YamlStore { text: string | null; raw: Record<string, unknown>; problem: string | null; onChange: () => void; constructor(app: App, path: () => string); load(): Promise<void>; names(): string[]; def(name: string): Record<string, unknown>; value(name: string): unknown; editable(name: string): boolean; change(name: string, mutate: (def: Record<string, unknown>) => void): Promise<boolean>; renameEntry(from: string, to: string): Promise<void>; remove(name: string): Promise<void>; flush(): Promise<void> }`. `change` keeps today's comment confirm, conflict reload and 600 ms save. `def` is the entry as a map (`{}` when it isn't one); `value` is the raw entry, e.g. `'string'` for a shorthand property.
  - `class SchemaFolder { stores: Record<SchemaFile, YamlStore>; legacy: YamlStore; onChange: () => void; mode(): 'folder' | 'legacy' | 'none'; result(): SchemaResult; errors(file: SchemaFile, entry: string): string[]; rename(layer: 'valueTypes' | 'properties', from: string, to: string): Promise<void>; load(): Promise<void>; flush(): Promise<void> }`. Folder mode when `schemaFolder` is set and any of the three files exists; folder wins over the legacy file.
  - `rename` asks one confirm listing every entry it edits, refuses if any is read-only (anchors), then applies the edits with `change` / `renameEntry`.

- [ ] **Step 1:** Build the stores and wire `main.ts`; `pnpm build`. Expected: builds.
- [ ] **Step 2:** Convert modal: lists `changes` ("`rating`: places now accept 0–10, was 1–5") and the three files' text (`foldLists(stringifyYaml(x))`), notes that comments are not carried over and the old file stays; on confirm creates the three files next to the old file (refusing to overwrite existing ones) and sets `schemaFolder`.
- [ ] **Step 3:** In the dev vault, put a copy of ZK2026's schema at `typecheck-schema.yaml`, `obsidian plugin:reload id=note-typecheck`, run the convert command, confirm. Expected: three files, no console errors (`obsidian dev:errors`).
- [ ] **Step 4:** Proof on ZK2026 data: in the dev vault, compare `checkNote` over ZK2026's notes' frontmatter (export with `obsidian vault=ZK2026 eval`) between tag `0.9.0` (checked out with `git worktree add` under the session scratchpad) and this branch; every difference must be one of: an untyped note's property now checked, an unlisted defined property now value-checked, or one of `rating` / `status` / `form`. Write the counts per class to the session scratchpad.
- [ ] **Step 5:** `pnpm test && pnpm typecheck && pnpm exec eslint .` Expected: clean.
- [ ] **Step 6:** Folder and legacy both present in the dev vault: the editors and Check vault use the folder. Then commit `git commit -m "Read the schema from a folder of three files, convert the old file"`

### Task 6: Three editors

**Files:**

- Create: `src/obsidian/editor-ui.ts` (`confirm`, `askName`, `pickName(app, title, names): Promise<string | null>` via `SuggestModal`, `nameProblem`, `PageCtx`, control key helpers)
- Create: `src/obsidian/value-types-page.ts`, `src/obsidian/properties-page.ts`, `src/obsidian/objects-page.ts`
- Modify: `src/obsidian/settings.ts` (three pages after "Schema folder"; route control keys by prefix)
- Modify: `styles.css`
- Delete: `src/obsidian/schema-editor.ts`

**Interfaces:**

- Consumes: `SchemaFolder`, `toForm`, `fromForm`, `editForm`, `formValue`, `describeForm`, `entryValue`.
- Produces: control keys `JSON.stringify(['v', entry, prop])` (value types), `['p', entry, prop]` (properties), `['o', entry, prop]` (objects), `['or', object, property]` (required toggle). Each page module exports `xPage(folder, ctx): SettingDefinitionItem<string>`, `getX(folder, key): unknown`, `setX(folder, key, value): Promise<boolean>` (true: re-render).

- [ ] **Step 0: Legacy and empty states.** In legacy mode the three pages show one row, "Convert to edit", running the convert command; with no schema at all, one row running "Create example schema".
- [ ] **Step 1: Value types page.** List of entries (built-ins and ready-made shown first, marked, read-only, with "Copy to file" for ready-made); entry page = today's field page minus Required/Default; kind dropdown uses the UI labels; add, delete, rename (via `folder.rename('valueTypes', …)`).
- [ ] **Step 2: Properties page.** List with `describeForm` beside each; entry page: value type (value types and built-ins), its limits when built-in, default (YAML), aliases (comma-separated), "Used by" (read-only list of objects); add, delete, rename.
- [ ] **Step 3: Objects page.** List; entry page: extends, folder, strictness, properties list (add with `pickName` over defined properties, delete, reorder), a Required toggle per listed property; `shared` shown first as "Shared (every object)".
- [ ] **Step 4: Speed and ghosting.** With the converted ZK2026 schema in the dev vault (144 properties, 56 objects), time opening each page (`performance.now()` around the click in `obsidian eval`). Over 300 ms: switch entry sub-pages to `page: () => SettingPage` factories. Ghosting: add `.setting-page.is-sliding { background-color: var(--background-primary); }` to `styles.css`, then ask the owner to confirm in a visible window.
- [ ] **Step 5:** Exercise in the dev vault: add a value type, a property using it, an object listing it as required; rename the value type; check the three files with `cat`. Expected: each change rewrites only its entries, references renamed, no console errors.
- [ ] **Step 6:** `pnpm test && pnpm typecheck && pnpm exec eslint . && pnpm build`. Expected: clean. Commit `git commit -m "Separate editors for value types, properties and objects"`

### Task 7: Docs, ZK2026 and release

**Files:**

- Modify: `README.md`, `note-typecheck-plan.md`
- External: ZK2026 `Utilities/Typechecking/`, the hub artifact (slug `eac49b1a-ceab-458a-888d-9e001b419854`)

- [ ] **Step 1:** README and plan use Value types, Properties, Objects, Schema folder, Object properties; document the three files and the convert command.
- [ ] **Step 2:** ZK2026: convert with a script that keeps the file's comments (kinds' comments to `value-types.yaml`, field comments to `properties.yaml`, section comments to `objects.yaml`), check `parseSchemaFiles` of the result equals `convertSchema` of the old file's registry, show the owner the three files and the Task 5 step 4 difference counts, and write them only after the owner approves. Set `schemaFolder` to `Utilities/Typechecking`.
- [ ] **Step 3:** With the owner's go-ahead: `pnpm test`, `pnpm version 0.10.0`, push commit and tag, confirm CI and the Release workflow pass and the release has `main.js`, `manifest.json`, `styles.css`.
- [ ] **Step 4:** Hub: v0.10.0 in Releases and the plan table; the three layers under "Shipped since the reviews".
