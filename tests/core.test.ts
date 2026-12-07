import { describe, expect, it } from 'vitest'
import { checkNote, checkValue, inferType } from '../src/core/check'
import { applyPatch, fixSafe, insertBody } from '../src/core/fixes'
import { globToRegExp, isIgnored } from '../src/core/ignore'
import { renderReport } from '../src/core/report'
import { propertyTypes, typeChanges } from '../src/core/property-types'
import { parseSchema } from '../src/core/schema'
import type { CheckOptions, Frontmatter, ValueSpec } from '../src/core/types'

// The plan's example schema, as parseYaml returns it.
const SCHEMA = {
	book: {
		folder: 'Books',
		fields: {
			author: { link: 'person', required: true },
			status: { enum: ['to-read', 'reading', 'done'], default: 'to-read', required: true },
			rating: { number: [1, 5] },
			started: { date: true },
			tags: { list: 'string' },
			done: 'boolean',
			title: 'string',
			editors: { list: { link: true } },
		},
		aliases: { author: ['writer', 'by'], started: ['start_date'] },
	},
	person: { folder: 'People', strict: 'strict', fields: { born: { date: true } } },
	'reading-list': { folder: 'Books/Lists' },
}

const { registry, errors } = parseSchema(SCHEMA)
const OPTS: CheckOptions = { typeKeys: ['type'], strictness: 'standard' }

const check = (frontmatter: Frontmatter, path = 'Books/Dune.md', opts = OPTS) =>
	checkNote({ path, frontmatter }, registry, opts)
const codes = (fm: Frontmatter, path?: string) => check(fm, path).map((d) => d.code)
const BOOK = { type: 'book', author: '[[Frank Herbert]]', status: 'done' }

describe('parseSchema', () => {
	it('parses the example schema cleanly', () => {
		expect(errors).toEqual([])
		expect(registry.types.book.fields.rating.spec).toEqual({ kind: 'number', min: 1, max: 5 })
		expect(registry.types.book.fields.author).toEqual({
			spec: { kind: 'link', target: 'person' },
			required: true,
		})
		expect(registry.types.book.fields.tags.spec).toEqual({ kind: 'list', of: { kind: 'string' } })
		expect(registry.types.book.fields.editors.spec).toEqual({ kind: 'list', of: { kind: 'link' } })
		expect(registry.types.book.aliases).toEqual({
			writer: 'author',
			by: 'author',
			start_date: 'started',
		})
		expect(registry.types.person.strictness).toBe('strict')
	})

	it('accepts empty input', () => {
		expect(parseSchema(null)).toEqual({ registry: { types: {} }, errors: [] })
	})

	it('reports bad entries and keeps the good ones', () => {
		const r = parseSchema({
			a: {
				fields: {
					ok: 'string',
					two: { string: true, number: true },
					bad: { number: 'x' },
					e: { enum: [] },
					nested: { list: { list: 'string' } },
					weird: { date: true, colour: 'red' },
				},
				aliases: { ghost: ['g'], ok: 'ok' },
				extra: 1,
			},
			b: 'nope',
			c: { strict: 'very' },
		})
		expect(Object.keys(r.registry.types)).toEqual(['a', 'c'])
		expect(Object.keys(r.registry.types.a.fields)).toEqual(['ok', 'weird'])
		expect(r.errors).toHaveLength(10)
		expect(parseSchema([1]).errors).toHaveLength(1)
	})

	it('supports open number ranges', () => {
		const r = parseSchema({ t: { fields: { n: { number: [0, null] } } } })
		expect(r.registry.types.t.fields.n.spec).toEqual({ kind: 'number', min: 0 })
	})
})

describe('checkValue', () => {
	const fixOf = (r: ReturnType<typeof checkValue>) => (!r.ok && 'fixed' in r ? r.fixed : 'NOFIX')

	it('unwraps a one-item list where one value is expected', () => {
		const status: ValueSpec = { kind: 'enum', values: ['review', 'done'] }
		const r = checkValue(status, ['review'])
		expect(!r.ok && r.message).toContain('single value')
		expect(fixOf(r)).toBe('review')
		expect(fixOf(checkValue(status, ['Done']))).toBe('done') // unwrap + case fix
		expect(fixOf(checkValue(status, ['nope']))).toBe('NOFIX')
		expect(fixOf(checkValue(status, ['review', 'done']))).toBe('NOFIX')
		expect(fixOf(checkValue(status, ['done', 'done']))).toBe('done') // duplicates are one value
		expect(fixOf(checkValue({ kind: 'number' }, ['3']))).toBe(3)
		expect(fixOf(checkValue({ kind: 'link' }, ['[[A]]']))).toBe('[[A]]')
		// unquoted [[A]] is still the nested-list case, not a list of one
		expect(fixOf(checkValue({ kind: 'link' }, [['A']]))).toBe('[[A]]')
	})

	it('coerces numeric strings, respecting ranges', () => {
		expect(checkValue({ kind: 'number' }, 4).ok).toBe(true)
		expect(fixOf(checkValue({ kind: 'number' }, '4'))).toBe(4)
		expect(fixOf(checkValue({ kind: 'number' }, ' -2.5 '))).toBe(-2.5)
		expect(fixOf(checkValue({ kind: 'number', max: 5 }, '9'))).toBe('NOFIX')
		expect(fixOf(checkValue({ kind: 'number', min: 1 }, 0))).toBe('NOFIX')
		expect(fixOf(checkValue({ kind: 'number' }, 'four'))).toBe('NOFIX')
		expect(fixOf(checkValue({ kind: 'number' }, ''))).toBe('NOFIX')
	})

	it('coerces boolean strings', () => {
		expect(fixOf(checkValue({ kind: 'boolean' }, 'true'))).toBe(true)
		expect(fixOf(checkValue({ kind: 'boolean' }, 'FALSE'))).toBe(false)
		expect(fixOf(checkValue({ kind: 'boolean' }, 'yes'))).toBe('NOFIX')
	})

	it('coerces scalars to text', () => {
		expect(fixOf(checkValue({ kind: 'string' }, 12))).toBe('12')
		expect(fixOf(checkValue({ kind: 'string' }, { a: 1 }))).toBe('NOFIX')
	})

	it('accepts real ISO dates only', () => {
		expect(checkValue({ kind: 'date' }, '2024-03-12').ok).toBe(true)
		expect(checkValue({ kind: 'date' }, '2024-03-12T10:30').ok).toBe(true)
		expect(checkValue({ kind: 'date' }, '2024-02-30').ok).toBe(false)
		expect(fixOf(checkValue({ kind: 'date' }, '12/03/2024'))).toBe('NOFIX')
	})

	it('fixes enum case only when unambiguous', () => {
		expect(fixOf(checkValue({ kind: 'enum', values: ['done'] }, 'Done'))).toBe('done')
		expect(fixOf(checkValue({ kind: 'enum', values: ['1', '2'] }, 1))).toBe('1')
		expect(fixOf(checkValue({ kind: 'enum', values: ['a', 'A'] }, 'a '))).toBe('NOFIX')
		expect(fixOf(checkValue({ kind: 'enum', values: ['done'] }, 'dne'))).toBe('NOFIX')
	})

	it('quotes unquoted links', () => {
		expect(checkValue({ kind: 'link' }, '[[Jane]]').ok).toBe(true)
		expect(fixOf(checkValue({ kind: 'link' }, [['Jane']]))).toBe('[[Jane]]')
		expect(fixOf(checkValue({ kind: 'link' }, 'Jane'))).toBe('NOFIX')
		expect(fixOf(checkValue({ kind: 'link' }, ['Jane']))).toBe('NOFIX')
	})

	it('wraps scalars in lists and fixes items', () => {
		const strings = { kind: 'list', of: { kind: 'string' } } as const
		expect(checkValue(strings, ['a']).ok).toBe(true)
		expect(fixOf(checkValue(strings, 'a'))).toEqual(['a'])
		expect(fixOf(checkValue(strings, ['a', 2]))).toEqual(['a', '2'])
		expect(fixOf(checkValue(strings, ['a', {}]))).toBe('NOFIX')
		const links = { kind: 'list', of: { kind: 'link' } } as const
		expect(fixOf(checkValue(links, [['A'], '[[B]]']))).toEqual(['[[A]]', '[[B]]'])
		expect(fixOf(checkValue(links, [['A']]))).toEqual(['[[A]]'])
	})
})

describe('checkNote', () => {
	it('passes a valid note', () => {
		expect(check({ ...BOOK, rating: 4, tags: ['sf'], aliases: ['x'], cssclasses: [] })).toEqual([])
	})

	it('ignores untyped notes outside typed folders', () => {
		expect(check({ title: 1 }, 'Inbox/x.md')).toEqual([])
		expect(check(undefined as unknown as Frontmatter, 'Inbox/x.md')).toEqual([])
	})

	it('suggests a type from the folder, longest folder first', () => {
		const [d] = check({}, 'Books/Lists/2024.md')
		expect(d.code).toBe('missing-type')
		expect(d.fix).toMatchObject({ tier: 'suggested', patch: { set: { type: 'reading-list' } } })
		expect(inferType('Books/Dune.md', registry)).toBe('book')
		expect(inferType('Bookshelf/x.md', registry)).toBe(null)
	})

	it('normalises the type value', () => {
		for (const [t, want] of [
			[' book', 'book'],
			['Book', 'book'],
			[[' Book'], ['book']], // a list stays a list
		]) {
			const d = check({ ...BOOK, type: t }).find((x) => x.code === 'type-format')
			expect(d?.fix).toMatchObject({ tier: 'safe', patch: { set: { type: want } } })
		}
		expect(check({ ...BOOK, type: ['book'] })).toEqual([])
		expect(codes({ ...BOOK, type: 3 })).toEqual(['invalid-type'])
		expect(codes({ ...BOOK, type: 'bok' })).toEqual(['unknown-type'])
		// unknown names in a list are reported, known ones still checked
		expect(codes({ ...BOOK, type: ['bok', 'book'], rating: 9 })).toEqual([
			'unknown-type',
			'invalid-value',
		])
	})

	it('flags wrong-typed values with safe fixes', () => {
		const ds = check({ ...BOOK, rating: '4', done: 'true', status: 'Done', tags: 'sf' })
		expect(ds.map((d) => [d.field, d.fix?.tier, d.fix?.patch.set])).toEqual([
			['status', 'safe', { status: 'done' }],
			['rating', 'safe', { rating: 4 }],
			['done', 'safe', { done: true }],
			['tags', 'safe', { tags: ['sf'] }],
		])
	})

	it('flags unfixable values without a fix', () => {
		const ds = check({ ...BOOK, rating: 9, started: '12/03/2024', status: 'dne' })
		expect(ds.map((d) => d.code)).toEqual(['invalid-value', 'invalid-value', 'invalid-value'])
		expect(ds.every((d) => d.fix === undefined)).toBe(true)
	})

	it('renames declared aliases, unless both are set', () => {
		const [d] = check({ ...BOOK, start_date: '2024-01-01' })
		expect(d.code).toBe('alias')
		expect(d.fix?.patch).toEqual({ set: { started: '2024-01-01' }, delete: ['start_date'] })
		expect(codes({ ...BOOK, started: '2024-01-01', start_date: '2024-01-02' })).toEqual([
			'alias-conflict',
		])
	})

	it('counts a required field set via its alias as present', () => {
		expect(codes({ type: 'book', writer: '[[X]]', status: 'done' })).toEqual(['alias'])
	})

	it('reports missing required fields, suggesting the default', () => {
		const ds = check({ type: 'book' })
		expect(ds.map((d) => [d.field, d.fix?.tier])).toEqual([
			['author', undefined],
			['status', 'suggested'],
		])
		expect(codes({ ...BOOK, author: '' })).toEqual(['missing-required'])
	})

	it('grades unknown fields by strictness', () => {
		const fm = { ...BOOK, colour: 'red' }
		expect(check(fm)[0].severity).toBe('hint')
		expect(check(fm, undefined, { ...OPTS, strictness: 'strict' })[0].severity).toBe('error')
		expect(check(fm, undefined, { ...OPTS, strictness: 'loose' })).toEqual([])
		// per-type strictness wins over the global setting
		const person = { type: 'person', colour: 'red' }
		expect(check(person, 'People/x.md', { ...OPTS, strictness: 'loose' })[0].severity).toBe('error')
	})

	it('honours type-ignore', () => {
		expect(check({ ...BOOK, rating: 'x', 'type-ignore': ['rating'] })).toEqual([])
		expect(check({ ...BOOK, rating: 'x', 'type-ignore': 'rating' })).toEqual([])
		expect(check({ type: 'book', 'type-ignore': true })).toEqual([])
		expect(codes({ type: 'book', status: 'done', 'type-ignore': ['author'] })).toEqual([])
	})

	it('uses the configured type key', () => {
		const opts = { ...OPTS, typeKeys: ['kind'] }
		const { type, ...rest } = BOOK
		expect(check({ ...rest, kind: type }, undefined, opts)).toEqual([])
		expect(codes({ ...rest, kind: type })).toEqual(['missing-type'])
	})
})

describe('several types', () => {
	const { registry: multi } = parseSchema({
		zettel: {
			strict: 'standard',
			fields: { maturity: { enum: ['seedling', 'evergreen'] }, hub: { list: 'string' } },
		},
		domain: {
			strict: 'strict',
			fields: { hub: { link: true }, quick: { boolean: true, required: true } },
			aliases: { maturity: 'stage', quick: ['fast'] },
		},
		comic: { fields: { issue: { number: true, required: true } } },
		source: { fields: { format: { enum: ['comic', 'book'] }, title: 'string' } },
	})
	const run = (fm: Frontmatter, typeKeys = ['type']) =>
		checkNote({ path: 'x.md', frontmatter: fm }, multi, { typeKeys, strictness: 'loose' })

	it('merges fields of every listed type', () => {
		expect(run({ type: ['zettel', 'domain'], maturity: 'seedling', quick: true })).toEqual([])
		expect(run({ type: ['zettel', 'domain'], maturity: 'x' }).map((d) => d.code)).toEqual([
			'invalid-value',
			'missing-required',
		])
	})

	it('lets the first type win a conflicting field, and says so', () => {
		const ds = run({ type: ['zettel', 'domain'], hub: '[[A]]', quick: true })
		expect(ds[0]).toMatchObject({ code: 'field-conflict', field: 'hub' })
		// zettel declares hub as a list, so the link is wrapped, never flip-flopped
		expect(ds[1].fix?.patch).toEqual({ set: { hub: ['[[A]]'] } })
		const fm: Frontmatter = { type: ['zettel', 'domain'], hub: '[[A]]', quick: true }
		fixSafe('x.md', fm, multi, { typeKeys: ['type'], strictness: 'loose' })
		expect(fm.hub).toEqual(['[[A]]'])
	})

	it('uses the strictest strictness among the types', () => {
		const ds = run({ type: ['zettel', 'domain'], quick: true, colour: 1 })
		expect(ds.find((d) => d.code === 'unknown-field')?.severity).toBe('error')
		expect(ds.find((d) => d.code === 'unknown-field')?.message).toContain('`zettel` or `domain`')
	})

	it('never treats a declared field of one type as an alias of another', () => {
		expect(run({ type: ['zettel', 'domain'], maturity: 'seedling', quick: true })).toEqual([])
		expect(run({ type: 'domain', fast: true }).map((d) => d.code)).toEqual(['alias'])
	})

	it('adds types from extra type keys, ignoring names the schema lacks', () => {
		const keys = ['type', 'format']
		expect(run({ type: 'source', format: 'comic' }, keys).map((d) => d.code)).toEqual([
			'missing-required',
		])
		expect(run({ type: 'source', format: 'comic', issue: 1 }, keys)).toEqual([])
		expect(run({ type: 'source', format: 'book' }, keys)).toEqual([]) // no `book` type: fine
		expect(run({ type: 'source', format: 'novel' }, keys).map((d) => d.code)).toEqual([
			'invalid-value', // still checked as source's `format` field
		])
		// a secondary key alone types the note
		expect(run({ format: 'comic' }, keys).map((d) => d.code)).toEqual(['missing-required'])
		// a secondary key not declared as a field is not "unknown"
		expect(run({ type: 'comic', issue: 1, format: 'comic' }, ['type', 'format'])).toEqual([])
	})
})

describe('common fields', () => {
	const { registry: reg, errors: errs } = parseSchema({
		common: {
			fields: { icon: 'string', tasks: { number: [0, null] }, hub: 'string' },
			aliases: { icon: ['emoji'] },
		},
		zettel: { fields: { hub: { list: 'string' } } },
	})
	const run = (fm: Frontmatter) =>
		checkNote({ path: 'x.md', frontmatter: fm }, reg, { typeKeys: ['type'], strictness: 'strict' })

	it('is not a type', () => {
		expect(errs).toEqual([])
		expect(Object.keys(reg.types)).toEqual(['zettel'])
		expect(run({ type: 'common' }).map((d) => d.code)).toEqual(['unknown-type'])
	})

	it('applies to every typed note', () => {
		expect(run({ type: 'zettel', icon: 'book', tasks: null })).toEqual([])
		expect(run({ type: 'zettel', tasks: '3' })[0].fix?.patch).toEqual({ set: { tasks: 3 } })
		expect(run({ type: 'zettel', emoji: 'x' }).map((d) => d.code)).toEqual(['alias'])
	})

	it('yields to a type that declares the same field, without a conflict', () => {
		const ds = run({ type: 'zettel', hub: 'a' })
		expect(ds.map((d) => d.code)).toEqual(['invalid-value'])
		expect(ds[0].fix?.patch).toEqual({ set: { hub: ['a'] } })
	})

	it("never blocks a type's old name", () => {
		const { registry: r } = parseSchema({
			common: { fields: { author: 'string' } },
			book: { fields: { authors: { list: 'string' } }, aliases: { authors: ['author'] } },
		})
		const ds = checkNote({ path: 'x.md', frontmatter: { type: 'book', author: ['A'] } }, r, OPTS)
		expect(ds.map((d) => d.code)).toEqual(['alias'])
	})

	it('rejects folder and strict', () => {
		expect(parseSchema({ common: { folder: 'X', strict: 'loose' } }).errors).toHaveLength(2)
	})
})

describe('fixes', () => {
	it('applies patches', () => {
		const fm: Frontmatter = { a: 1, b: 2 }
		applyPatch(fm, { set: { c: 1 }, delete: ['a'] })
		expect(fm).toEqual({ b: 2, c: 1 })
	})

	it('fixes everything safe, chaining alias rename then coercion', () => {
		const fm: Frontmatter = {
			type: ['Book'],
			by: [['Frank Herbert']],
			status: 'DONE',
			rating: '5',
			tags: 'sf',
			started: '12/03/2024',
		}
		const applied = fixSafe('Books/Dune.md', fm, registry, OPTS)
		expect(fm).toEqual({
			type: ['book'],
			author: '[[Frank Herbert]]',
			status: 'done',
			rating: 5,
			tags: ['sf'],
			started: '12/03/2024', // ambiguous: left alone
		})
		expect(applied.every((f) => f.tier === 'safe')).toBe(true)
		expect(applied.length).toBe(6)
		expect(check(fm).map((d) => d.code)).toEqual(['invalid-value'])
	})

	it('never applies suggested fixes', () => {
		const fm: Frontmatter = { type: 'book', author: '[[X]]' }
		expect(fixSafe('Books/x.md', fm, registry, OPTS)).toEqual([])
		expect(fm).toEqual({ type: 'book', author: '[[X]]' })
		const untyped: Frontmatter = {}
		expect(fixSafe('Books/x.md', untyped, registry, OPTS)).toEqual([])
		expect(untyped).toEqual({})
	})
})

describe('ignore globs', () => {
	it('always ignores dot paths', () => {
		expect(isIgnored('.trash/x.md', [])).toBe(true)
		expect(isIgnored('a/.backup/x.md', [])).toBe(true)
		expect(isIgnored('a/b.md', [])).toBe(false)
	})

	it('matches folders, stars and globstars', () => {
		expect(isIgnored('Archive/2020/x.md', ['Archive'])).toBe(true)
		expect(isIgnored('Archive/x.md', ['Archive/**'])).toBe(true)
		expect(isIgnored('Archived/x.md', ['Archive'])).toBe(false)
		expect(isIgnored('a/b/Templates/x.md', ['**/Templates'])).toBe(true)
		expect(isIgnored('Templates/x.md', ['**/Templates'])).toBe(true)
		expect(isIgnored('Daily/2024-01-01.md', ['Daily/*.md'])).toBe(true)
		expect(isIgnored('Daily/sub/x.md', ['Daily/*.md'])).toBe(false)
		expect(isIgnored('a.md', ['', '  '])).toBe(false)
		expect(globToRegExp('a+b(1).md').test('a+b(1).md')).toBe(true)
	})
})

describe('renderReport', () => {
	it('lists problems per note, errors first', () => {
		const md = renderReport(
			[
				{ path: 'b.md', diagnostics: check({ ...BOOK, rating: '4', colour: 'red' }) },
				{ path: 'a.md', diagnostics: [] },
			],
			['x: bad'],
			2
		)
		expect(md).toContain('Checked 2 notes: 1 errors, 0 warnings, 1 hints.')
		expect(md).toContain('## Schema problems\n\n- x: bad')
		expect(md).toContain('### [[b]]')
		expect(md).not.toContain('[[a]]')
		expect(md.indexOf('**error**')).toBeLessThan(md.indexOf('**hint**'))
	})

	it('says when all is well', () => {
		expect(renderReport([], [], 0)).toContain('No problems found.')
	})
})

describe('review regressions', () => {
	it('never merges two aliases of one field', () => {
		const fm: Frontmatter = { ...BOOK, start_date: '2024-01-01', begun: '2023-05-05' }
		const { registry: r } = parseSchema({
			book: { ...SCHEMA.book, aliases: { started: ['start_date', 'begun'] } },
		})
		expect(fixSafe('Books/x.md', fm, r, OPTS)).toEqual([])
		expect(fm.start_date).toBe('2024-01-01')
		expect(checkNote({ path: 'x.md', frontmatter: fm }, r, OPTS).map((d) => d.code)).toEqual([
			'alias-conflict',
			'alias-conflict',
		])
		// an empty alias is just removed, never written over a real value
		const fm2: Frontmatter = { ...BOOK, start_date: '2024-01-01', begun: null }
		fixSafe('Books/x.md', fm2, r, OPTS)
		expect(fm2.started).toBe('2024-01-01')
		expect('begun' in fm2).toBe(false)
	})

	it('ignores Object.prototype names', () => {
		expect(codes({ ...BOOK, constructor: 'x', toString: 'y' })).toEqual([
			'unknown-field',
			'unknown-field',
		])
		expect(codes({ type: 'constructor' })).toEqual(['unknown-type'])
	})

	it('coerces numeric text only when exact', () => {
		const r1 = checkValue({ kind: 'number' }, '9780306406157123')
		const r2 = checkValue({ kind: 'number' }, '1e400')
		expect(!r1.ok && 'fixed' in r1).toBe(false)
		expect(!r2.ok && 'fixed' in r2).toBe(false)
		expect(checkValue({ kind: 'number' }, '4.0')).toMatchObject({ fixed: 4 })
	})

	it('rejects impossible times', () => {
		expect(checkValue({ kind: 'date' }, '2024-03-12T25:99').ok).toBe(false)
		expect(checkValue({ kind: 'date' }, '2024-03-12T23:59:59Z').ok).toBe(true)
	})

	it('does not create links from report messages', () => {
		const md = renderReport(
			[{ path: 'b.md', diagnostics: check({ ...BOOK, author: 'Jane' }) }],
			[],
			1
		)
		expect(md).not.toContain('like [[Note]]')
		expect(md).toContain('like \\[\\[Note]]')
	})
})

describe('empty properties', () => {
	const opts: CheckOptions = { ...OPTS, removeEmpty: true, keepEmpty: ['tasks'] }
	const empties = (fm: Frontmatter, o = opts) =>
		check(fm, 'Books/Dune.md', o).filter((d) => d.code === 'empty-field')

	it('is off unless asked for', () => {
		expect(empties({ ...BOOK, rating: null }, OPTS)).toEqual([])
	})

	it('offers to delete null, blank and empty-list values', () => {
		const ds = empties({ ...BOOK, rating: null, title: ' ', editors: [], tasks: null })
		expect(ds.map((d) => d.field)).toEqual(['rating', 'title', 'editors']) // tasks is kept
		expect(ds[0].fix).toMatchObject({ tier: 'safe', patch: { delete: ['rating'] } })
	})

	it('covers untyped notes, and leaves aliases and type-ignore alone', () => {
		expect(empties({ colour: '' }, opts).map((d) => d.field)).toEqual(['colour'])
		// an empty old name already gets its own "remove" fix
		expect(empties({ ...BOOK, writer: null })).toEqual([])
		expect(empties({ ...BOOK, rating: null, 'type-ignore': ['rating'] })).toEqual([])
	})

	it('is applied by fixSafe', () => {
		const fm: Frontmatter = { ...BOOK, rating: null, tasks: null }
		fixSafe('Books/Dune.md', fm, registry, opts)
		expect(fm).toEqual({ ...BOOK, tasks: null })
	})
})

describe('property types', () => {
	const { registry: reg } = parseSchema({
		common: { fields: { icon: 'string' } },
		book: {
			fields: {
				title: 'string',
				authors: { list: 'string' },
				rating: { number: [1, 5] },
				done: 'boolean',
				started: { date: true },
				status: { enum: ['a'] },
				hub: { link: true },
				tags: { list: 'string' },
			},
		},
		zettel: { fields: { hub: { list: { link: true } }, title: 'string' } },
	})

	it('maps each field to an Obsidian type, skipping conflicts and built-ins', () => {
		expect(propertyTypes(reg)).toEqual({
			types: {
				title: 'text',
				authors: 'multitext',
				rating: 'number',
				done: 'checkbox',
				started: 'date',
				status: 'text',
				icon: 'text',
			},
			conflicts: ['hub'],
		})
	})

	it('lists only what would change', () => {
		const wanted = { title: 'text', authors: 'multitext', rating: 'number' } as const
		expect(typeChanges(wanted, { title: 'text', authors: 'text' })).toEqual([
			{ property: 'authors', from: 'text', to: 'multitext' },
			{ property: 'rating', from: undefined, to: 'number' },
		])
	})
})

describe('invalid values to tags', () => {
	const { registry: reg } = parseSchema({
		book: {
			fields: {
				status: { enum: ['read', 'next'] },
				form: { list: { enum: ['physical', 'digital'] } },
				rating: { number: [1, 5] },
				condition: { enum: ['used'] },
			},
		},
	})
	const opts: CheckOptions = {
		...OPTS,
		invalidTag: { prefix: 'invalid', fields: ['status', 'form', 'rating'] },
	}
	const fixOf = (fm: Frontmatter, o = opts) =>
		checkNote({ path: 'x.md', frontmatter: fm }, reg, o).find((d) => d.code === 'invalid-value')
			?.fix

	it('is off unless asked for', () => {
		expect(fixOf({ type: 'book', status: 'new-source' }, OPTS)).toBeUndefined()
		// condition is an enum, but not one of the chosen fields
		expect(fixOf({ type: 'book', condition: 'new' })).toBeUndefined()
	})

	it('moves an unknown enum value to a tag', () => {
		expect(fixOf({ type: 'book', status: 'New Source!' })).toMatchObject({
			tier: 'safe',
			label: 'Move status to #invalid/status/new-source',
			patch: { delete: ['status'], addTags: ['invalid/status/new-source'] },
		})
	})

	it('moves only the bad items of a list, keeping fixable ones', () => {
		expect(fixOf({ type: 'book', form: ['digital-kindle', 'Physical'] })?.patch).toEqual({
			set: { form: ['physical'] },
			addTags: ['invalid/form/digital-kindle'],
		})
	})

	it('leaves non-enum fields alone', () => {
		expect(fixOf({ type: 'book', rating: 9 })).toBeUndefined()
	})

	it('keeps the one valid value of a list, moving the rest to tags', () => {
		expect(fixOf({ type: 'book', status: ['Read', 'to-move'] })).toMatchObject({
			label: 'Keep status read, move #invalid/status/to-move to tags',
			patch: { set: { status: 'read' }, addTags: ['invalid/status/to-move'] },
		})
		expect(fixOf({ type: 'book', status: ['x', 'y'] })?.patch).toEqual({
			delete: ['status'],
			addTags: ['invalid/status/x', 'invalid/status/y'],
		})
		// two valid values: no way to choose
		expect(fixOf({ type: 'book', status: ['read', 'next'] })).toBeUndefined()
		expect(fixOf({ type: 'book', status: ['read', 'next', 'x'] })).toBeUndefined()
	})

	it('adds to existing tags, also when several move at once', () => {
		const fm: Frontmatter = { type: 'book', status: 'x', form: ['y'], tags: 'keep' }
		fixSafe('x.md', fm, reg, opts)
		expect(fm).toEqual({ type: 'book', tags: ['keep', 'invalid/status/x', 'invalid/form/y'] })
	})
})

describe('invalid links to the body', () => {
	const { registry: reg } = parseSchema({
		hub: {
			fields: { description: 'string', tasks: { number: true }, status: { enum: ['done'] } },
		},
	})
	const opts: CheckOptions = { ...OPTS, linksToBody: true }
	const fixOf = (fm: Frontmatter, o = opts) =>
		checkNote({ path: 'x.md', frontmatter: fm }, reg, o).find((d) => d.code === 'invalid-value')
			?.fix

	it('is off unless asked for', () => {
		expect(fixOf({ type: 'hub', description: ['[[A]]', '[[B]]'] }, OPTS)).toBeUndefined()
	})

	it('moves links and URLs a field does not take to the body', () => {
		expect(fixOf({ type: 'hub', description: ['[[A]]', '[[B]]'] })).toMatchObject({
			tier: 'safe',
			label: 'Move description to the note body',
			patch: { delete: ['description'], body: ['description: [[A]], [[B]]'] },
		})
		expect(fixOf({ type: 'hub', tasks: ['https://a.example'] })?.patch).toEqual({
			delete: ['tasks'],
			body: ['tasks: https://a.example'],
		})
	})

	it('leaves anything that is not all links alone', () => {
		expect(fixOf({ type: 'hub', description: ['[[A]]', 'plain'] })).toBeUndefined()
		expect(fixOf({ type: 'hub', status: 'nope' })).toBeUndefined()
	})

	it('inserts lines after the frontmatter, with a blank line', () => {
		expect(insertBody('---\na: 1\n---\n# Title\n', ['x: [[A]]'])).toBe(
			'---\na: 1\n---\n\nx: [[A]]\n\n# Title\n'
		)
		expect(insertBody('---\na: 1\n---\n\nText', ['x'])).toBe('---\na: 1\n---\n\nx\n\nText')
		expect(insertBody('No frontmatter', ['x'])).toBe('x\n\nNo frontmatter')
	})
})

describe('patterns', () => {
	const { registry: reg, errors: errs } = parseSchema({
		place: {
			fields: {
				isbn: { string: true, pattern: '97[89]\\d{10}' },
				codes: { list: { string: true, pattern: '[A-Z]{3}' } },
			},
		},
	})
	const isbn = reg.types.place.fields.isbn.spec
	const fixOf = (r: ReturnType<typeof checkValue>) => (!r.ok && 'fixed' in r ? r.fixed : 'NOFIX')

	it('parses', () => {
		expect(errs).toEqual([])
		expect(isbn).toEqual({ kind: 'string', pattern: '97[89]\\d{10}' })
	})

	it('matches the whole value', () => {
		expect(checkValue(isbn, '9780306406157').ok).toBe(true)
		expect(checkValue(isbn, 'x9780306406157').ok).toBe(false)
		expect(checkValue(isbn, '97803064061570').ok).toBe(false)
		expect(fixOf(checkValue(isbn, 'abc'))).toBe('NOFIX')
	})

	it('fixes only what is certain', () => {
		expect(fixOf(checkValue(isbn, ' 9780306406157 '))).toBe('9780306406157')
		expect(fixOf(checkValue(isbn, 9780306406157))).toBe('9780306406157')
		expect(fixOf(checkValue(isbn, 12))).toBe('NOFIX')
	})

	it('works in lists', () => {
		const codes = reg.types.place.fields.codes.spec
		expect(checkValue(codes, ['LHR', 'JFK']).ok).toBe(true)
		expect(checkValue(codes, ['LHR', 'jfk']).ok).toBe(false)
	})

	it('reports bad patterns', () => {
		const r = parseSchema({
			t: {
				fields: {
					a: { string: true, pattern: '(' },
					b: { number: true, pattern: '\\d' },
					c: { string: true, pattern: 3 },
				},
			},
		})
		expect(r.errors).toHaveLength(3)
		expect(Object.keys(r.registry.types.t.fields)).toEqual([])
	})
})

describe('kinds', () => {
	const { registry: reg, errors: errs } = parseSchema({
		place: {
			fields: {
				coords: 'latlng',
				home: { latlng: true, required: true },
				stops: { list: 'latlng' },
				lat: 'latitude',
			},
		},
		kinds: {
			latlng: { string: true, pattern: '-?\\d+(\\.\\d+)?, ?-?\\d+(\\.\\d+)?' },
			latitude: { number: [-90, 90] },
			gps: 'latlng',
		},
	})
	const LATLNG = { kind: 'string', pattern: '-?\\d+(\\.\\d+)?, ?-?\\d+(\\.\\d+)?' }

	it('is not a type, and resolves to its spec', () => {
		expect(errs).toEqual([])
		expect(Object.keys(reg.types)).toEqual(['place'])
		const f = reg.types.place.fields
		expect(f.coords).toEqual({ spec: LATLNG, required: false })
		expect(f.home).toEqual({ spec: LATLNG, required: true })
		expect(f.stops.spec).toEqual({ kind: 'list', of: LATLNG })
		expect(f.lat.spec).toEqual({ kind: 'number', min: -90, max: 90 })
	})

	it('checks notes', () => {
		const run = (fm: Frontmatter) =>
			checkNote({ path: 'x.md', frontmatter: fm }, reg, OPTS).map((d) => d.code)
		expect(run({ type: 'place', home: '51.5, -0.12', lat: 51.5 })).toEqual([])
		expect(run({ type: 'place', home: 'London', lat: 91 })).toEqual([
			'invalid-value',
			'invalid-value',
		])
	})

	it('reports bad kinds', () => {
		const r = parseSchema({
			kinds: {
				string: { number: true }, // shadows a built-in
				later: 'nope', // unknown
				withDefault: { string: true, default: 'x' }, // fields only
			},
			t: { fields: { a: 'ghost', b: { latlng: 'yes' } } },
		})
		expect(r.errors).toHaveLength(5)
		expect(parseSchema({ kinds: [1] }).errors).toHaveLength(1)
	})
})

describe('extends', () => {
	const { registry: reg, errors: errs } = parseSchema({
		comic: {
			extends: 'book',
			fields: { format: { enum: ['comic'], required: true }, rating: { number: [0, 10] } },
		},
		book: {
			extends: 'media',
			folder: 'Books',
			fields: { author: { string: true, required: true } },
			aliases: { title: ['name'] }, // a parent's field
		},
		media: {
			strict: 'strict',
			fields: { title: 'string', rating: { number: [1, 5] } },
			aliases: { rating: ['stars'] },
		},
	})
	const run = (fm: Frontmatter) =>
		checkNote({ path: 'x.md', frontmatter: fm }, reg, OPTS).map((d) => d.code)

	it('inherits fields, aliases and strictness, not the folder', () => {
		expect(errs).toEqual([])
		const comic = reg.types.comic
		expect(Object.keys(comic.fields).sort()).toEqual(['author', 'format', 'rating', 'title'])
		expect(comic.fields.rating.spec).toEqual({ kind: 'number', min: 0, max: 10 })
		expect(comic.aliases).toEqual({ name: 'title', stars: 'rating' })
		expect(comic.strictness).toBe('strict')
		expect(comic.folder).toBeUndefined()
		expect(comic.extends).toBe('book')
	})

	it('checks a note against the whole chain', () => {
		expect(run({ type: 'comic', author: 'A', format: 'comic', rating: 8 })).toEqual([])
		expect(run({ type: 'comic', format: 'comic', name: 'X', extra: 1 })).toEqual([
			'alias',
			'unknown-field',
			'missing-required',
		])
	})

	it('reports unknown parents and cycles', () => {
		const r = parseSchema({
			a: { extends: 'b', fields: { x: 'string' } },
			b: { extends: 'a' },
			c: { extends: 'c' },
			d: { extends: 'ghost' },
			e: { extends: 'common' },
			f: { extends: ['a'] },
			common: { extends: 'a' },
		})
		expect(r.errors).toHaveLength(6)
		expect(Object.keys(r.registry.types).sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
	})
})

describe('one-value enums', () => {
	it('fill in their only value as a safe fix', () => {
		const { registry: reg } = parseSchema({
			comic: { fields: { format: { enum: ['comic'], required: true } } },
		})
		const [d] = checkNote({ path: 'x.md', frontmatter: { type: 'comic' } }, reg, OPTS)
		expect(d.code).toBe('missing-required')
		expect(d.fix).toMatchObject({ tier: 'safe', patch: { set: { format: 'comic' } } })
	})
})
