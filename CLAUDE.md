# CLAUDE.md

Guidance for Claude Code in this repository.

## Project

Note Typecheck: an Obsidian plugin that checks note frontmatter against a user-written YAML schema and applies safe fixes. The design and build order live in `note-typecheck-plan.md`; follow it.

## Commands

```bash
pnpm dev         # watch build -> main.js
pnpm test        # Vitest (tests/, core only)
pnpm typecheck   # tsc -noEmit
pnpm build       # typecheck + production build
pnpm exec eslint .
pnpm format
```

## Layout

- `src/core/`: pure TypeScript. **No `obsidian` imports.** Takes plain objects (the schema as `parseYaml` returns it, frontmatter as `metadataCache` returns it).
  - `types.ts`: data model (TypeDef, ValueSpec, Diagnostic, Fix, Patch)
  - `schema.ts`: `parseSchema(raw)` -> registry + schema errors
  - `check.ts`: `checkValue`, `checkNote` -> diagnostics with optional fixes; resolves every type a note names (list values, several type keys) and merges their fields, first declaration wins
  - `fixes.ts`: `applyPatch`, `fixSafe` (applies safe fixes to a fixed point)
  - `ignore.ts`: ignore globs; dot-paths always ignored
  - `report.ts`: markdown for the report note
- `src/obsidian/`: settings tab (declarative `getSettingDefinitions`, Obsidian 1.13+), fix dry-run modal
- `src/main.ts`: plugin lifecycle and commands
- `tests/`: Vitest against `src/core/` only

## Rules

- Fix tiers: `safe` fixes must be deterministic; "Fix all safe" never applies `suggested`. Ambiguous fixes (locale dates, typos) are `suggested` or have no fix.
- Write frontmatter only through `app.fileManager.processFrontMatter`.
- Mobile-safe (`isDesktopOnly: false`): no Node APIs. No `innerHTML`. No runtime dependencies.
- Indentation: tabs. Prettier: no semicolons, single quotes, width 100.
