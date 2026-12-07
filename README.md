# Note Typecheck

A type checker for Obsidian notes. You define your properties and kinds of note in three YAML files; the plugin finds notes whose frontmatter has the wrong type or is misconfigured, and fixes what it can fix safely.

## Quick start

1. Run **Note Typecheck: Create example schema**. It writes three files to a `Typecheck` folder (the **Schema folder** setting).
2. Edit them in the settings pages, or by hand, to match your notes.
3. Say which object a note is: `type: book` in its frontmatter.
4. Run **Note Typecheck: Check vault**. It opens a report tab listing every problem. The tab is not a note, so no other plugin touches it; links open the note in a new tab, and the refresh button checks again.
5. Click **Fix N safe problems** at the top of the report (or run **Note Typecheck: Fix all safe problems**). It shows every change first and applies only when you confirm; the report then updates.

## Schema

The schema is three files in one folder:

| File               | Holds                                                         |
| ------------------ | ------------------------------------------------------------- |
| `value-types.yaml` | **Value types**: reusable shapes, like `rating` or `latlng`   |
| `properties.yaml`  | **Properties**: every property, defined once for the vault    |
| `objects.yaml`     | **Objects**: kinds of note (`book`, `place`) and their properties |

### Properties

Each property is defined once, and checked the same way on every note that has it, whatever the note's object, and on notes with no object at all. A `rating` can't mean 1–5 in one place and 0–10 in another.

```yaml
title: string # shorthand for { string: true }
author: { link: person, aliases: [writer, by] } # old names, renamed to `author`
status: { enum: [to-read, reading, done], default: to-read }
rating: { number: [1, 5] } # [min, max]; null for an open end
started: { date: true } # ISO: 2024-03-12
finished: boolean
tags: { list: string }
editors: { list: { link: true } }
coords: latlng # a value type
```

Built-in value types: `string`, `number`, `boolean`, `date`, `enum`, `link`, `list`, plus your own [value types](#value-types).

`link: person` records that the link should point at a `person` note. That target is not checked yet; only the link's form is.

A text property can take a `pattern`, a regular expression the whole value must match:

```yaml
isbn: { string: true, pattern: '97[89]\d{10}' }
```

A mismatch has no automatic fix, apart from trimming stray whitespace. A schema error reports a pattern that doesn't compile.

`default` is offered when an object requires the property and a note lacks it. Whether a property is required belongs to the object, not here.

### Value types

A value type names a shape to reuse, written like a property without `default` or `aliases`. One can build on another declared above it.

```yaml
rating: { number: [0, 10] }
latitude: { number: [-90, 90] }
reading-status: { enum: [to-read, reading, done] }
```

Four are ready-made, with no entry needed: `email`, `url`, `phone` and `latlng`. An entry with the same name replaces the ready-made one.

Separate latitude and longitude properties need no regex: a number range checks them, and fixes `"51.5"` to `51.5`.

### Objects

An object is a kind of note. It lists its properties, and which of them are required.

```yaml
media:
  properties: [title, rating]
  required: [title]

book:
  extends: media
  folder: Books # suggests this object for notes with none in Books/
  strict: standard # optional: overrides the global strictness
  properties: [author, status, started]
  required: [author]

shared:
  properties: [icon, obsidianUIMode]
```

`extends` names one parent object. The child gets the parent's properties, required ones and `strict`; `folder` is not inherited. Chains work (`comic` → `book` → `media`); a cycle or an unknown parent is a schema error.

`when` makes an object apply on its own, to notes with certain values, so a note needs no extra `type`:

```yaml
star-wars:
  when: { franchise: [Star Wars (Franchise), Star Wars Legends (Franchise)] }
  properties: [era, era-event, timeline]

sw-film:
  extends: film
  when: { franchise: [Star Wars (Franchise), Star Wars Legends (Franchise)] }
  properties: [era, timeline]
  required: [era, timeline]
```

A note with `format: film` and `franchise: "[[Star Wars (Franchise)]]"` is then `film`, `star-wars` and `sw-film`. Each property in `when` must match; a list means any of its values. Values compare without link brackets, `|alias`, `#heading` and folder path, ignoring case. With `extends`, the object applies only on top of its parent (here, notes that are already `film`); without it, to any note that matches. `when` is not inherited.

`shared` is reserved: its properties belong to every object, so plugin-managed keys need listing only once. `folder` and `strict` do not apply to it.

A property a note has but its object doesn't list is reported by **Strictness**. It is still checked against its definition.

### Converting the old single file

Earlier versions read one `typecheck-schema.yaml` with types, `fields`, `kinds` and `common`. It keeps working until you convert it. **Note Typecheck: Convert schema to folder** (or the button in settings) writes the three files beside it, after a preview, and switches to the folder. The old file is left where it is.

Where several types defined the same field differently, the definition most of them used wins, and the preview lists every property whose rules change for some type. Comments in the old file are not carried over.

## Several objects per note

A note can be more than one object: `type: [domain, zettel]`. It gets the properties of all of them:

- A property is required if any of the objects requires it.
- The strictest `strict:` among the objects applies.

**Object properties** (settings) can also list more than one property, e.g. `type, format`. The first is the note's own object: an unknown name there is an error, and folder inference fills it in. Later properties only add objects the schema defines, so with a `comic` object, `format: comic` adds comic's properties, and `format: book` with no `book` object changes nothing.

## Obsidian property types

**Note Typecheck: Set property types from schema** gives every property in `properties.yaml` an explicit Obsidian property type, so none is left on Automatic: `list` → List, `string`/`enum`/`link` → Text, `number` → Number, `boolean` → Checkbox, `date` → Date. It previews each change first. Obsidian has no plugin API for this, so the command edits `.obsidian/types.json`, which Obsidian reloads.

Note: YAML parsers cap alias use. Anchor shapes (`&text`, `*text`), not whole entries: an alias to a block that itself holds aliases counts many times over.

## Escape hatch

`type-ignore: [rating]` in a note's frontmatter skips those properties, like `@ts-ignore`. `type-ignore: true` skips the whole note.

## Fixes

| Problem                                      | Fix                     | Applied by "Fix all safe" |
| -------------------------------------------- | ----------------------- | ------------------------- |
| `rating: "4"`, `done: "true"`, `title: 12`   | coerce the value        | yes                       |
| `status: Done`                               | `done`                  | yes                       |
| `tags: sf` where a list is expected          | `[sf]`                  | yes                       |
| `author: [[Jane]]` unquoted (a nested list)  | `"[[Jane]]"`            | yes                       |
| `start_date:` (a declared alias)             | rename to `started`     | yes                       |
| `type: Book`, `type: [Book]` (object names)  | `book`, `[book]`        | yes                       |
| Missing required one-value enum              | insert that value       | yes                       |
| Missing required property with a `default`   | insert the default      | no (suggested)            |
| `isbn: 9780306406157` (a number, `pattern`)  | `"9780306406157"`       | yes                       |
| Note with no object in an object's `folder`  | set the object          | no (suggested)            |
| `started: 12/03/2024`, out-of-range, typos   | none: fix by hand       | no                        |
| Text that doesn't match its `pattern`        | none: fix by hand       | no                        |

Undo: the core **File recovery** plugin keeps snapshots of changed files.

## Settings

- **Schema folder**: the folder holding the three files.
- **Schema file (old format)**: the single-file schema, read until you convert it. Shown only while no schema folder is in use.
- **Value types**, **Properties**, **Objects**: one page per file, edited in place. The YAML files stay the source of truth, and you can keep editing them by hand or by script:
  - Each change rewrites only the entry it touches, about half a second after you stop typing. Comments and formatting in every other entry stay byte for byte.
  - Editing an entry that holds comments asks first, because rewriting it drops them.
  - Renaming a value type or property rewrites every entry that uses it, across the files, after one confirm.
  - An entry that uses YAML anchors, aliases or merge keys (`&x`, `*x`, `<<:`) is read-only here, since rewriting it would break the anchor. So is a property written in a shape the page can't show.
  - If the file's copy of an entry changed since the page opened (by hand, a script or sync), nothing is written: the page reloads and says so.
  - Changes to the files elsewhere show up in the pages as they happen.
- **Object properties**: the frontmatter keys that say which object a note is, comma-separated (default `type`). Suggests property names used in the vault.
- **Strictness**: how to treat a property the note's object doesn't list: `strict` (errors), `standard` (hints), `loose` (ignored).
- **Ignore**: globs to skip (`Archive`, `**/Templates`). Dot-folders are always skipped.
- **Move invalid values to tags**: properties to apply this to, comma-separated (e.g. `status`); empty is off. In those, a value outside the property's `enum` moves to a tag under **Invalid value tag** (default `invalid`) as a safe fix: `status: new-source` becomes `#invalid/status/new-source`. In a list only the bad items move. A single-value property given a list (`status: [watchlist, new-source]`) keeps its one valid value and tags the rest; with two or more valid values it is left for you. Non-enum properties are left for you.
- **Move invalid links to the note body**: off by default. When on, a property holding only links or URLs, where the property takes neither (e.g. `description: ["[[A]]", "[[B]]"]`), is removed and written just below the frontmatter as `description: [[A]], [[B]]`, as a safe fix. The body is written first, so a failed write duplicates the links rather than losing them.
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
