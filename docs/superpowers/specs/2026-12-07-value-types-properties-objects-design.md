# Value types, Properties, Objects

Date: 2026-12-07. Status: draft, for approval.

## Why

The schema has three ideas mixed together under vague names. "Types" in the editor means note types, "kinds" means reusable value shapes, and the rules for a property are repeated inside every type that uses it (ZK2026: 386 declarations for 144 properties). The settings editor puts all of it on one long page, which is slow and clunky to open and shows the previous page through it while it slides in.

The owner wants three separate things, each with its own editor, built bottom-up: define value types, use them in properties, use properties in objects, and assign objects to notes. Above all: **a property works the same way everywhere in the vault.** There are no competing definitions of one property, and no object can change a property's rules.

## Names

| Name           | What it is                                                                         | Example                                                      | Was                            |
| -------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------ |
| **Value type** | A reusable shape for a value                                                       | email, lat/long, rating 0–10, `format` (one of comic, book…) | `kinds:`                       |
| **Property**   | A frontmatter property, defined once for the vault: its value type and limits      | `rating` is a rating; `authors` is a list of text            | a field, repeated in each type |
| **Object**     | A kind of note: which properties it has, which are required, its folder and parent | book, comic, place                                           | a "type" (top-level entry)     |

Notes still say which object they are with `type: book` (and `format: comic`). The setting that names those properties becomes **Object properties** (was "Type properties").

## Goals

1. Three files in one folder, one per layer:
   ```
   Utilities/Typechecking/
     value-types.yaml
     properties.yaml
     objects.yaml
   ```
   The setting **Schema folder** replaces **Schema file**.
2. Three separate editors in settings: **Value types**, **Properties**, **Objects**. Each edits only its own file, one entry at a time, as the current editor does.
3. One definition per property. The file format allows nothing else.
4. Properties are checked on **every note** they appear on, whether or not the note is an object (ignore globs still apply).
5. Objects list their properties and which are required. They cannot change a property's rules.
6. Ready-made value types: `email`, `url`, `phone`, `latlng`.
7. A command converts the current single-file schema into the three files, with a preview.

## Non-goals

- Link target checking (plan step 4), generators (step 6).
- Per-object overrides of a property (decided: no).
- A fourth "central" file. The folder setting does that job.
- Storing the schema in plugin settings: it stays plain YAML you can script against.

## Anti-goals (failure even if it works)

- Two definitions that both apply to one property.
- An editor save that reformats or drops anything outside the entry it changed (apart from comments inside that entry, after a confirm, as today).
- A conversion that silently changes what a property accepts. Every change must be shown first.

## File formats

**value-types.yaml.** Each entry is a value spec as today (`string`, `number`, `boolean`, `date`, `enum`, `link`, `list`, `pattern`). An entry may use an earlier one.

```yaml
rating: { number: [0, 10] }
texts: { list: string }
format:
  enum: [comic, book, film]
format-list: { list: format }
isbn: { string: true, pattern: '97[89]\d{10}' }
```

**properties.yaml.** Each entry is a property name and its value spec (a value type by name, or written out). `default` (offered when an object requires the property and it is missing) and `aliases` (old names that "Fix all safe" renames, now vault-wide) belong here. `required` does not: it is the object's.

```yaml
title: string
rating: rating
authors: texts
status: { enum: [watchlist, reading, read] }
author:
  link: person
  aliases: [writer, by]
```

**objects.yaml.** Each entry is an object. `properties` and `required` are lists of property names; `required` must be a subset of `properties` (including inherited ones). `shared` (reserved, was `common`) lists properties every object may have.

```yaml
shared:
  properties: [icon, cover, domain, theme]
source:
  strict: loose
  properties: [title, format, authors, rating, status]
literature:
  folder: 10 Literature
  properties: [title, sources, authors, year, status]
  required: [sources]
comic:
  extends: source
  properties: [upc, universe]
```

`extends`: one parent; its properties, required list and strictness are inherited, its folder is not. Cycles and unknown parents are schema errors, as today.

## How checking works

- Every property on a note that has a definition in properties.yaml is checked against it, on any note outside the ignore globs.
- If the note is one or more objects (by its object properties, or inferred from its folder as a suggestion, as today): a missing required property is reported (with the property's `default` as a suggested fix, or a safe fix for a one-value enum, as today), and a property the objects don't list (including `shared` and inherited ones) is reported by strictness: strict errors, standard hints, loose nothing.
- A property on a note that has no definition: reported only by the strictness of the note's objects; ignored on notes that aren't objects.
- Aliases: a property's old names are renamed as a safe fix on any note.
- Several objects on one note: the union of their property lists and required lists. The current `field-conflict` warning goes away, since a property has one definition.
- `type-ignore` on a note still silences the named properties.
- "Set property types from schema" reads properties.yaml (one definition each, so no conflicts to resolve).
- Messages and the report say "object" where they say "type" today.
- Schema errors: a property naming an unknown value type, an object listing an unknown property, `required` naming a property the object doesn't list, a value type shadowing a built-in.

## Built-in and ready-made value types

Built-in, reserved names: `string`, `number`, `boolean`, `date`, `enum`, `link`, `list`.

Ready-made (my call: defined by the plugin, but a file entry of the same name replaces it, since phone formats vary):

- `email`: one `@`, a dot in the domain, no spaces.
- `url`: `http://` or `https://`, no spaces.
- `phone`: digits, spaces, `+`, `-`, `(`, `)`, at least 7 digits.
- `latlng`: `lat, lng` with lat −90..90 and lng −180..180, as text.

The editors show built-ins with Obsidian's names (Text, Number, Checkbox, Date, Link, One of, List); the YAML keeps today's keys, so existing files and scripts keep working. (My call.)

## Editors

Settings:

```
Note Typecheck
  Schema folder        Utilities/Typechecking
  Value types   ›      21 · 4 ready-made
  Properties    ›      144
  Objects       ›      56
  Object properties    type, format
  …the other settings
```

- **Value types:** a list. Each opens a page with the kind, its limits (range, values, pattern, link target), and whether it's a list. Ready-made ones are shown, marked, and can be copied into the file to change them.
- **Properties:** a list with its value type beside each name. Each opens a page: value type (pick one, or "custom" to set kind and limits inline), default, aliases, and which objects use it (read-only, for orientation).
- **Objects:** a list. Each opens a page: extends, folder, strictness, a list of properties (add from a searchable picker of defined properties, remove, reorder), and a required toggle per property.
- **Renaming** a value type or property rewrites every entry that refers to it, in every file, after one confirm listing them. Entries that use YAML anchors stay read-only; if any of them refers to the renamed name, the rename is refused with that list.
- Saving, conflict handling, anchors and comments work as in the current editor (one entry rewritten per change, a confirm before dropping comments, a reload instead of an overwrite when the file changed meanwhile).

## Conversion

Command **Convert schema to folder**, offered when the setting points at a single `.yaml` file:

1. `kinds:` entries become value-types.yaml.
2. Each field name becomes one property. When objects disagree on a field's spec, the property takes the spec most objects use, and the preview lists every object whose spec differs and what it will now accept. (ZK2026's three: `rating` becomes 0–10 for places; `status` accepts `review` for sources; `form` becomes free text for `reference`. These match what the owner chose.)
3. Each type becomes an object listing its fields; `required: true` fields go to `required`; `common` becomes `shared`; type aliases move to their properties (none in ZK2026).
4. A preview shows the three files and the conflict list. Nothing is written until confirmed. The old file is left where it is.

Until converted, the plugin still checks with the single file (converted in memory), and the editors show only "Convert to edit".

## Constraints

- `src/core/` stays free of Obsidian imports and is what the tests cover. The three-file parser, the converter, reference renaming and the checking changes go there.
- Frontmatter is written only through `processFrontMatter`; schema files through `vault.process`.
- Mobile-safe: no Node APIs, no `innerHTML`, no runtime dependencies, no regex lookbehind.
- The fallow gate (complexity, CRAP with coverage) applies.

## Approaches considered

- **A. One file, three sections** (`value-types:`, `properties:`, `objects:`). One file to script against; the editors would share it. Not chosen: the owner prefers a file per layer.
- **B. Three files in a folder.** Chosen. Each editor owns one file, so a script or sync touching one file can't collide with an edit to another, and the folder setting replaces a central file.
- **C. Keep today's format, three editors over it.** Cheapest, but "one definition per property" could only be a warning, and the file stays repetitive. Not chosen.
- A fourth central file was considered and dropped: its only content would be the three paths.

## Left to the builder

- Whether Obsidian's declarative settings can build list sub-pages lazily; with 144 properties and 56 objects, building every sub-page up front may be what makes the editor slow. If it can't, keep each sub-page's items minimal.
- The ghosting: confirm in a visible settings window; if it is the slide-in page's transparent background, give `.setting-page` the tab's background in `styles.css`.
- Exact regexes for the ready-made value types (tested in `src/core`).
- README, `note-typecheck-plan.md` and the hub artifact follow the new names. Release as 0.10.0.
- Order of work: core parser and checking, converter (prove on ZK2026: same verdicts on every typed note except the three listed conflicts), then the editors.
