# Note Typecheck

A type checker for Obsidian notes. You define note types in a YAML file; the plugin finds notes whose frontmatter has the wrong type or is misconfigured, and fixes what it can fix safely.

## Quick start

1. Run **Note Typecheck: Create example schema**. It writes `typecheck-schema.yaml` to your vault root (the path is configurable).
2. Edit the schema to match your notes.
3. Give a note a type: `type: book` in its frontmatter.
4. Run **Note Typecheck: Check vault**. It writes a report note listing every problem.
5. Run **Note Typecheck: Fix all safe problems**. It shows every change first and applies only when you confirm.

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

Field kinds: `string`, `number`, `boolean`, `date`, `enum`, `link`, `list`.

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
| `type: [book]`, `type: Book`                 | `book`                  | yes                       |
| Missing required field with a `default`      | insert the default      | no (suggested)            |
| Untyped note in a type's `folder`            | set the type            | no (suggested)            |
| `started: 12/03/2024`, out-of-range, typos   | none: fix by hand       | no                        |

Undo: the core **File recovery** plugin keeps snapshots of changed files.

## Settings

- **Schema file**: vault path of the YAML schema.
- **Type property**: the frontmatter key that names the type (default `type`).
- **Strictness**: `strict` (unknown fields are errors), `standard` (hints), `loose` (ignored).
- **Ignore**: globs to skip (`Archive`, `**/Templates`). Dot-folders are always skipped.
- **Report note**: where "Check vault" writes its report.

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
