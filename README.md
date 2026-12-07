# Note Typecheck

A type checker for Obsidian notes. You define note types in a YAML file; the plugin finds notes whose frontmatter has the wrong type or is misconfigured, and fixes what it can fix safely.

## Quick start

1. Run **Note Typecheck: Create example schema**. It writes `typecheck-schema.yaml` to your vault root (the path is configurable).
2. Edit the schema to match your notes.
3. Give a note a type: `type: book` in its frontmatter.
4. Run **Note Typecheck: Check vault**. It opens a report tab listing every problem. The tab is not a note, so no other plugin touches it; links open the note in a new tab, and the refresh button checks again.
5. Click **Fix N safe problems** at the top of the report (or run **Note Typecheck: Fix all safe problems**). It shows every change first and applies only when you confirm; the report then updates.

## Schema

Each top-level key is a type name.

```yaml
book:
  folder: Books # suggests this type for untyped notes in Books/
  strict: standard # optional: overrides the global strictness
  fields:
    title: string # shorthand for { string: true }
    author: { link: person, required: true }
    status: { enum: [to-read, reading, done], default: to-read }
    rating: { number: [1, 5] } # [min, max]; null for an open end
    started: { date: true } # ISO: 2024-03-12
    finished: boolean
    tags: { list: string }
    editors: { list: { link: true } }
  aliases:
    author: [writer, by] # old names, renamed to `author`
    started: [start_date]
```

Field kinds: `string`, `number`, `boolean`, `date`, `enum`, `link`, `list`, plus your own [kinds](#kinds).

`link: person` records that the link should point at a `person` note. That target type is not checked yet; only the link's form is.

A text field can take a `pattern`, a regular expression the whole value must match:

```yaml
isbn: { string: true, pattern: '97[89]\d{10}' }
```

A mismatch has no automatic fix, apart from trimming stray whitespace. A schema error reports a pattern that doesn't compile.

### Kinds

`kinds` is reserved: it names value kinds to reuse, written like a field without `required` or `default`. A kind can build on one declared above it.

```yaml
kinds:
  latlng: { string: true, pattern: '-?\d+(\.\d+)?, ?-?\d+(\.\d+)?' }
  latitude: { number: [-90, 90] }

place:
  fields:
    coords: latlng # shorthand
    home: { latlng: true, required: true }
    stops: { list: latlng }
    lat: latitude
```

Separate latitude and longitude fields need no regex: a number range checks them, and fixes `"51.5"` to `51.5`.

### Extending a type

`extends` names one parent type. The child gets the parent's fields, aliases and `strict`, and its own declarations win; `folder` is not inherited. Chains work (`comic` → `book` → `media`); a cycle or an unknown parent is a schema error.

```yaml
media:
  fields:
    title: { string: true, required: true }
    rating: { number: [1, 5] }

book:
  extends: media
  folder: Books
  fields:
    author: { link: person, required: true }

comic:
  extends: book
  fields:
    format: { enum: [comic], required: true } # a fixed value
```

A note says `type: comic` and is checked against all three. A required enum with one value is a fixed value: if it's missing, "Fix all safe" fills it in.

### Common fields

`common` is reserved: its fields and aliases apply to every typed note, so plugin-managed keys need declaring only once. A type that declares the same field wins. `folder` and `strict` do not apply to it.

```yaml
common:
  fields:
    icon: string
    obsidianUIMode: { enum: [source, preview] }
```

## Several types per note

A note can have more than one type: `type: [domain, zettel]`. It is checked against all of them, as one merged set of fields:

- A field declared by several types is checked the way the first type declares it. If the types disagree, the note gets a `field-conflict` warning (so safe fixes can never undo each other).
- A field is required if any of the types requires it.
- The strictest `strict:` among the types applies.

**Type properties** (settings) can also list more than one property, e.g. `type, format`. The first is the note's own type: an unknown name there is an error, and folder inference fills it in. Later properties only add types the schema defines, so with a `comic` type in the schema, `format: comic` adds comic's fields, and `format: book` with no `book` type changes nothing.

## Obsidian property types

**Note Typecheck: Set property types from schema** gives every declared field an explicit Obsidian property type, so none is left on Automatic: `list` → List, `string`/`enum`/`link` → Text, `number` → Number, `boolean` → Checkbox, `date` → Date. It previews each change first. A property that two types declare as different Obsidian types is left alone. Obsidian has no plugin API for this, so the command edits `.obsidian/types.json`, which Obsidian reloads.

Note: YAML parsers cap alias use. Anchor shapes (`&text`, `*text`), not whole types: an alias to a block that itself holds aliases counts many times over.

## Escape hatch

`type-ignore: [rating]` in a note's frontmatter skips those fields, like `@ts-ignore`. `type-ignore: true` skips the whole note.

## Fixes

| Problem                                      | Fix                     | Applied by "Fix all safe" |
| -------------------------------------------- | ----------------------- | ------------------------- |
| `rating: "4"`, `done: "true"`, `title: 12`   | coerce the value        | yes                       |
| `status: Done`                               | `done`                  | yes                       |
| `tags: sf` where a list is expected          | `[sf]`                  | yes                       |
| `author: [[Jane]]` unquoted (a nested list)  | `"[[Jane]]"`            | yes                       |
| `start_date:` (a declared alias)             | rename to `started`     | yes                       |
| `type: Book`, `type: [Book]`                 | `book`, `[book]`        | yes                       |
| Missing required one-value enum              | insert that value       | yes                       |
| Missing required field with a `default`      | insert the default      | no (suggested)            |
| `isbn: 9780306406157` (a number, `pattern`)  | `"9780306406157"`       | yes                       |
| Untyped note in a type's `folder`            | set the type            | no (suggested)            |
| `started: 12/03/2024`, out-of-range, typos   | none: fix by hand       | no                        |
| Text that doesn't match its `pattern`        | none: fix by hand       | no                        |

Undo: the core **File recovery** plugin keeps snapshots of changed files.

## Settings

- **Schema file**: the YAML schema, picked from the vault's `.yaml` files.
- **Schema editor**: types, fields, aliases, common fields and kinds, edited in pages. The YAML file stays the source of truth, and you can keep editing it by hand or by script:
  - Each change rewrites only the entry it touches, about half a second after you stop typing. Comments and formatting in every other entry stay byte for byte.
  - Editing an entry that holds comments asks first, because rewriting it drops them.
  - An entry that uses YAML anchors, aliases or merge keys (`&x`, `*x`, `<<:`) is read-only here, since rewriting it would break the anchor. So is a field written in a shape the page can't show.
  - If the file's copy of an entry changed since the page opened (by hand, a script or sync), nothing is written: the page reloads and says so.
  - Changes to the file elsewhere show up in the page as they happen.
- **Type properties**: the frontmatter keys that name a note's types, comma-separated (default `type`). Suggests property names used in the vault.
- **Strictness**: `strict` (unknown fields are errors), `standard` (hints), `loose` (ignored).
- **Ignore**: globs to skip (`Archive`, `**/Templates`). Dot-folders are always skipped.
- **Move invalid values to tags**: properties to apply this to, comma-separated (e.g. `status`); empty is off. In those, a value outside the field's `enum` moves to a tag under **Invalid value tag** (default `invalid`) as a safe fix: `status: new-source` becomes `#invalid/status/new-source`. In a list only the bad items move. A single-value field given a list (`status: [watchlist, new-source]`) keeps its one valid value and tags the rest; with two or more valid values it is left for you. Non-enum fields are left for you.
- **Move invalid links to the note body**: off by default. When on, a property holding only links or URLs, where its field takes neither (e.g. `description: ["[[A]]", "[[B]]"]`), is removed and written just below the frontmatter as `description: [[A]], [[B]]`, as a safe fix. The body is written first, so a failed write duplicates the links rather than losing them.
- **Remove empty properties**: off by default. When on, properties with no value (empty, blank or `[]`) are hints with a safe fix that deletes them. **Keep these empty properties** lists ones to leave alone (e.g. `tasks`, which a task-count plugin writes empty).

## Development

```bash
pnpm install
pnpm dev        # watch build
pnpm test       # Vitest, core only
pnpm build      # typecheck + production build
```

`src/core/` is plain TypeScript with no Obsidian imports, so it is unit-tested directly. `src/obsidian/` and `src/main.ts` adapt it to the app.

## License

MIT
