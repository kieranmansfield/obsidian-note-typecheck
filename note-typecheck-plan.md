# Note Typecheck — Obsidian plugin plan

A type checker for Obsidian notes. It finds notes whose frontmatter has the wrong type or is misconfigured, and fixes as much as possible automatically. Types are defined as data (YAML), so the plugin is publishable.

Status: steps 1–2 built (core checker, report note, dry-run "Fix all safe"). Next: step 3.

---

## 1. Why build it

Existing tools cover part of this:

- **Metadata Menu** has fileClass schemas (field types, required values).
- **Templater** or core Templates scaffold new notes.
- **Bases** can list notes with missing or invalid properties.
- **Properties** (core) has typed fields but does not enforce them.

The gaps this plugin targets:

1. Catching wrong-typed and misconfigured values across the whole vault.
2. Auto-fixing them (coerce, rename, normalise), with a dry-run first.
3. Type-aware links (`author` must link to a `person` note).
4. One schema as the single source of truth (later: drives templates and Bases views).

Obsidian has no pre-save veto, so "hard validation on save" is not possible. Enforcement is: gate creation via a modal, flag on change, report vault-wide, fix on demand.

---

## 2. Design

### Framing

Treat it like `tsc` for notes:

- `check` command with diagnostics (error / warning / hint).
- Problems panel, click to jump to the note.
- Strictness levels: `strict` (properties a note's object doesn't list are errors), `standard`, `loose`. Settable globally and per object.
- Escape hatch: `type-ignore: [rating]` in frontmatter, like `@ts-ignore`.
- Inference: a note with no object gets a suggested one from its folder.
- Watch mode: re-check the changed note plus its backlinks (a link's target type may have changed).

### Schema: three YAML files in a user-configured folder

Parsed with Obsidian's built-in `parseYaml` (no dependencies). The core takes plain objects, so it is unit-testable and mobile-safe. A "Create example schema" command seeds the files. Ship no default objects.

- `value-types.yaml`: **value types**, reusable shapes (`rating: { number: [0, 10] }`). `email`, `url`, `phone` and `latlng` are ready-made.
- `properties.yaml`: **properties**, each defined once for the vault and checked on every note that has it.
- `objects.yaml`: **objects**, kinds of note, each listing its properties and which are required. `shared` lists properties every object has.

```yaml
# properties.yaml
author:  { link: person, aliases: [writer, by] }   # old names -> auto-rename
status:  { enum: [to-read, reading, done], default: to-read }
rating:  rating                                     # a value type
started: date

# objects.yaml
book:
  folder: Books              # infers the object when a note has none
  properties: [author, status, rating, started]
  required: [author]
```

The old single file (types with `fields`, `kinds`, `common`) still checks until a command converts it, after a preview.

The object property is `type` by default (configurable; several allowed, e.g. `type, format`).

### Architecture

```
src/core/        pure TS, no Obsidian imports
  schema.ts      parse + validate the schema itself
  check.ts       (note, registry) -> Diagnostic[]
  fixes.ts       each fix is a pure fn (frontmatter, ctx) -> patch
src/obsidian/    adapter
  events         metadataCache.on('changed'), vault.on('create')
  commands       Check vault, Fix all safe, New typed note
  views          Problems panel, status bar count
  fix apply      app.fileManager.processFrontMatter (atomic, keeps formatting)
tests/           Vitest, against core/ only
```

`core/` having no Obsidian imports gives a CLI / CI check for free.

### Diagnostics and fixes

Fix tiers:

- **safe**: deterministic. Applied in bulk by "Fix all safe".
- **suggested**: ambiguous. Shown as a diff, applied on confirm.
- **manual**: no automatic fix, diagnostic points at the problem.

| Problem | Fix | Tier |
|---|---|---|
| `rating: "4"` is a string | coerce to `4` | safe |
| `done: "true"` | coerce to boolean | safe |
| `started: 12/03/2024` | normalise to ISO | suggested (locale ambiguity) |
| Scalar where list expected | wrap in `[x]` | safe |
| `status: Done` (case) | `done` | safe |
| `status: dne` (typo) | nearest enum value | suggested |
| `auther:` (typo of known key) | rename to `author` | suggested |
| `start_date:` (declared alias) | rename to `started` | safe |
| `author: Jane` should be a link | `[[Jane]]` if it resolves | suggested |
| `author: [[Jane]]` unquoted | quote it (YAML parses a nested list) | safe |
| Link target is the wrong type | note picker | manual |
| Unresolved link | optionally create target | manual |
| Missing required field | insert default, or prompt | suggested |
| `type: bok` | nearest defined type | suggested |
| Missing `type` | infer from folder / tags | suggested |
| `type` in list form, quoted, or empty | normalise to plain string | safe |
| Unknown field in strict mode | remove, or add to schema | manual |

Safety:

- Bulk fixes are dry-run first (diff list, then apply).
- Undo path: Obsidian's core File Recovery plugin snapshots modified files. Say so in the README.
- "Fix all safe" never touches suggested or manual fixes.

### Required config from day one

- **Ignore globs.** Default-ignore dot-folders (copies of the vault, tool folders); allow user globs (e.g. an archive folder).

---

## 3. Build order

Each step is useful on its own.

1. **Core.** Data model for types, scalar checks (string, number, date, enum, list), `check(note)`, and a "Check vault" command that writes a report note.
2. **Safe fixes.** Dry-run plus "Fix all safe".
3. **Surface.** Problems panel, status bar count, change-triggered re-check.
4. **Link checks.** Resolve with `metadataCache.getFirstLinkpathDest`, compare the target's `type`. Backlink re-check.
5. **Suggested fixes.** Typos, alias renames, link wrapping, object inference.
6. **Generators.** Creation modal, template generation, Bases generation from the schema.
7. **Settings UI** for editing the schema: one page each for value types, properties and objects (YAML stays the source of truth).

## 4. Publishing checklist (community plugins)

- `manifest.json`: `id` must not contain "obsidian"; set `minAppVersion`.
- `versions.json`, README, `LICENSE`.
- Release assets: `main.js`, `manifest.json`, `styles.css`.
- `isDesktopOnly: false`: no Node APIs.
- No `innerHTML`. Register events and commands via the plugin API so they clean up on unload.
- Submit a PR to `obsidian-releases`.

## 5. Open decisions

1. Repo name and location (e.g. `~/Developer/note-typecheck`).
2. Test runner: Vitest (proposed).
3. Schema editing: **decided 2026-12-07**: settings-UI editors over the YAML files, which stay the source of truth. Each rewrites one top-level entry per change; entries with anchors are read-only. **Revised 2026-12-07**: the schema splits into value types, properties and objects, three files with an editor each; a property is defined once for the whole vault.
4. Object inheritance (`extends`): **decided 2026-12-07**: one parent per object; properties, required ones and `strict` inherited, `folder` not. Subtypes count as their parent: link checks (step 4) accept a `comic` where a `book` is asked for, and generated Bases (step 6) for `book` include comics.
5. Plugin display name (must not contain "Obsidian").

## 6. Next step

Scaffold the repo with `core/` and tests first (types, checker, safe fixes), with no Obsidian code until the checker passes its tests.
