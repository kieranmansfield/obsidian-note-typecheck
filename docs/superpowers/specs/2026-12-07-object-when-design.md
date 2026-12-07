# Objects that apply by condition (`when`)

Approved in conversation, 7 Dec 2026.

## Why

The owner wants franchise-specific objects in ZK2026 (Star Wars, MCU, Doctor Who), each with a subtype per media format: `sw-film` extends `film`, `dw-book` extends `book`. Notes say their format (`format: film`) and link their franchise (`franchise: "[[Star Wars (Franchise)]]"`), but nothing on a note names `sw-film`, and editing hundreds of notes to say so is ruled out.

## Design

An object may say when it applies:

```yaml
sw-film:
  extends: film
  when: { franchise: [Star Wars (Franchise), Star Wars Legends (Franchise)] }
  properties: [era, timeline]
  required: [era, timeline]

star-wars:
  when: { franchise: [Star Wars (Franchise), Star Wars Legends (Franchise)] }
  properties: [era, era-event, timeline, order]
```

- `when` maps property names to a value or a list of values (any of). Every property listed must match.
- A note's value matches when it is, or contains, one of the values. Values compare without link brackets, `|alias`, `#heading` and folder path, ignoring case: `"[[Lore/Star Wars (Franchise)|SW]]"` matches `Star Wars (Franchise)`.
- With `extends`, the object applies only on top of its parent: the note must already be the parent object or one of its subtypes (from the object properties, or from another `when` object). Without `extends`, it applies to any note that matches, including one with no object.
- `when` is the object's own: subtypes don't inherit it.
- A `when` object can still be named directly (`type: sw-film`).
- Schema errors: `when` that isn't a map of names to text or lists of text (numbers count as text: `season: 1`); `when` on `shared`.

## Not in scope

Conditions other than equality (ranges, absence), and conditions on tags or folders.

## UI

The Objects page gets a "When" field, one condition per line: `franchise: Star Wars (Franchise), Star Wars Legends (Franchise)`.

## Names

Subtypes take the format object's name: `sw-film`, not `sw-movie`.
