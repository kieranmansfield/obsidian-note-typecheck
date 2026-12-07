import { describe, expect, it } from 'vitest'
import {
	aliasesFromText,
	aliasesToText,
	describeForm,
	editForm,
	entryValue,
	whenFromText,
	type FieldForm,
	findEntries,
	foldLists,
	formValue,
	fromForm,
	renameReferences,
	replaceEntry,
	toForm,
} from '../src/core/schema-edit'

const FILE = `# My schema
book: # books
  folder: Books
  fields:
    title: string

    # who wrote it
    author: { link: person }

# People
person:
  fields: { born: { date: true } }
base: &base
  fields: { a: string }
other:
  <<: *base
`

describe('findEntries', () => {
	it('finds top-level blocks, leaving comments before a key to that key', () => {
		const es = findEntries(FILE)!
		expect(es.map((e) => e.name)).toEqual(['book', 'person', 'base', 'other'])
		const book = es[0]
		expect(FILE.slice(book.start, book.end)).toBe(
			'book: # books\n  folder: Books\n  fields:\n    title: string\n\n    # who wrote it\n    author: { link: person }\n'
		)
		expect(book).toMatchObject({ editable: true, comments: true })
		expect(es[1]).toMatchObject({ editable: true, comments: false })
	})

	it('marks anchors, aliases and merge keys read-only', () => {
		const es = findEntries(FILE)!
		expect(es[2].editable).toBe(false)
		expect(es[3].editable).toBe(false)
	})

	it('handles quoted keys, CRLF and an empty file', () => {
		expect(findEntries('"my type":\n  fields: {}\n')![0].name).toBe('my type')
		expect(findEntries('a:\r\n  x: 1\r\nb: {}\r\n')!.map((e) => e.name)).toEqual(['a', 'b'])
		expect(findEntries('')).toEqual([])
		expect(findEntries('# only a comment\n')).toEqual([])
	})

	it('refuses files that are not a block map', () => {
		expect(findEntries('{ book: {} }')).toBeNull()
		expect(findEntries('- a\n- b\n')).toBeNull()
		expect(findEntries('a: 1\n---\nb: 2\n')).toBeNull()
	})
})

describe('replaceEntry', () => {
	it('replaces one entry and keeps every other byte', () => {
		const out = replaceEntry(FILE, 'person', 'person:\n  folder: People\n')
		expect(out).toBe(
			FILE.replace('person:\n  fields: { born: { date: true } }\n', 'person:\n  folder: People\n')
		)
	})

	it('appends a new entry and deletes one', () => {
		expect(replaceEntry('a: 1\n', 'b', 'b: 2\n')).toBe('a: 1\n\nb: 2\n')
		expect(replaceEntry('a: 1', 'b', 'b: 2\n')).toBe('a: 1\n\nb: 2\n')
		expect(replaceEntry('', 'b', 'b: 2\n')).toBe('b: 2\n')
		expect(replaceEntry('a: 1\nb: 2\nc: 3\n', 'b', null)).toBe('a: 1\nc: 3\n')
		expect(replaceEntry('a: 1\n\nb: 2\n', 'b', null)).toBe('a: 1\n')
	})

	it('refuses a read-only entry or a file it cannot read', () => {
		expect(() => replaceEntry(FILE, 'base', 'base: {}\n')).toThrow()
		expect(() => replaceEntry('{ a: 1 }', 'a', 'a: 2\n')).toThrow()
	})
})

describe('field forms', () => {
	const KINDS = ['latlng']
	const round = (raw: unknown) => fromForm(toForm(raw, KINDS)!)

	it('reads every shape the schema accepts', () => {
		expect(toForm('string', KINDS)).toEqual({
			kind: 'string',
			list: false,
			required: false,
			extra: {},
		})
		expect(toForm('list', KINDS)).toMatchObject({ kind: 'string', list: true })
		expect(toForm({ number: [1, null], required: true }, KINDS)).toMatchObject({
			kind: 'number',
			min: 1,
			required: true,
		})
		expect(toForm({ enum: ['a', 'b'], default: 'a' }, KINDS)).toMatchObject({
			kind: 'enum',
			values: ['a', 'b'],
			default: 'a',
		})
		expect(toForm({ list: { link: 'person' } }, KINDS)).toMatchObject({
			kind: 'link',
			list: true,
			target: 'person',
		})
		expect(toForm({ string: true, pattern: '\\d+' }, KINDS)).toMatchObject({ pattern: '\\d+' })
		expect(toForm('latlng', KINDS)).toMatchObject({ kind: 'latlng' })
	})

	it('returns null for shapes it cannot show', () => {
		expect(toForm({ string: true, number: true }, KINDS)).toBeNull()
		expect(toForm({ list: { list: 'string' } }, KINDS)).toBeNull()
		expect(toForm({ number: 'x' }, KINDS)).toBeNull()
		expect(toForm(3, KINDS)).toBeNull()
		expect(toForm('ghost', KINDS)).toBeNull()
	})

	it('writes the shortest form, and keeps keys it does not know', () => {
		expect(round('string')).toBe('string')
		expect(round({ string: true })).toBe('string')
		expect(round('latlng')).toBe('latlng')
		expect(round({ number: [1, 5] })).toEqual({ number: [1, 5] })
		expect(round({ number: true })).toBe('number')
		expect(round({ list: 'string', required: true })).toEqual({ list: 'string', required: true })
		expect(round({ list: { link: 'person' } })).toEqual({ list: { link: 'person' } })
		expect(round({ string: true, pattern: 'x', note: 'mine' })).toEqual({
			string: true,
			pattern: 'x',
			note: 'mine',
		})
		expect(round({ enum: ['a'], required: true, default: 'a' })).toEqual({
			enum: ['a'],
			required: true,
			default: 'a',
		})
	})
})

describe('alias text', () => {
	it('round-trips', () => {
		const raw = { author: ['writer', 'by'], started: 'start_date' }
		expect(aliasesToText(raw)).toBe('author: writer, by\nstarted: start_date')
		expect(aliasesFromText('author: writer, by\n\n started : start_date \nbad line')).toEqual({
			author: ['writer', 'by'],
			started: ['start_date'],
		})
		expect(aliasesToText(undefined)).toBe('')
	})
})

describe('foldLists', () => {
	it('folds short lists of plain scalars into flow style', () => {
		const block =
			'book:\n  fields:\n    rating:\n      number:\n        - 1\n        - 10\n  aliases:\n    title:\n      - name\n      - "a, b"\n'
		expect(foldLists(block)).toBe(
			'book:\n  fields:\n    rating:\n      number: [1, 10]\n  aliases:\n    title: [name, "a, b"]\n'
		)
	})

	it('leaves lists of maps, unsafe scalars and nested lists alone', () => {
		const maps = 'a:\n  - x: 1\n  - y: 2\n'
		const unsafe = 'a:\n  - a, b\n  - c\n'
		const nested = 'a:\n  -\n    - 1\n'
		expect(foldLists(maps)).toBe(maps)
		expect(foldLists(unsafe)).toBe(unsafe)
		expect(foldLists(nested)).toBe(nested)
	})
})

describe('form controls', () => {
	const form = (raw: unknown) => toForm(raw, ['latlng']) as FieldForm

	it('describes a field in one line', () => {
		expect(describeForm(null)).toBe('Edited in the file')
		expect(describeForm(form('string'))).toBe('string')
		expect(describeForm(form({ link: 'person', required: true }))).toBe('link to person, required')
		expect(describeForm(form({ link: true }))).toBe('link')
		expect(describeForm(form({ number: [1, null] }))).toBe('number 1–…')
		expect(describeForm(form({ number: [null, 10] }))).toBe('number …–10')
		expect(describeForm(form({ list: { enum: ['a', 'b'] } }))).toBe('list of one of a, b')
		expect(describeForm(form({ enum: [] }))).toBe('one of …')
		expect(describeForm(form({ string: true, pattern: '\\d+' }))).toBe('string matching \\d+')
	})

	it('reads control values', () => {
		const f = form({ number: [1, null], required: true })
		expect(formValue(f, 'kind')).toBe('number')
		expect(formValue(f, 'required')).toBe(true)
		expect(formValue(f, 'list')).toBe(false)
		expect(formValue(f, 'min')).toBe('1')
		expect(formValue(f, 'max')).toBe('')
		expect(formValue(f, 'pattern')).toBe('')
		expect(formValue(form({ enum: ['a', 'b'] }), 'values')).toBe('a\nb')
		expect(formValue(form('enum'), 'values')).toBe('')
	})

	it('applies control changes', () => {
		const f = form({ string: true, pattern: 'x' })
		editForm(f, 'kind', 'enum')
		expect(f).toMatchObject({ kind: 'enum', values: [] })
		expect(f.pattern).toBeUndefined()
		editForm(f, 'values', ' a \n\nb ')
		expect(f.values).toEqual(['a', 'b'])
		editForm(f, 'kind', 'string')
		editForm(f, 'pattern', '\\d+')
		expect(fromForm(f)).toEqual({ string: true, pattern: '\\d+' })
		editForm(f, 'pattern', '')
		expect(fromForm(f)).toBe('string')

		editForm(f, 'kind', 'number')
		editForm(f, 'min', '2')
		editForm(f, 'max', 'abc') // not a number: ignored
		expect(fromForm(f)).toEqual({ number: [2, null] })
		editForm(f, 'min', ' ')
		expect(fromForm(f)).toBe('number')

		editForm(f, 'kind', 'link')
		editForm(f, 'target', 'person')
		expect(fromForm(f)).toEqual({ link: 'person' })
		editForm(f, 'target', '')
		expect(fromForm(f)).toBe('link')

		editForm(f, 'list', true)
		editForm(f, 'required', true)
		editForm(f, 'default', ['x'])
		expect(fromForm(f)).toEqual({ list: 'link', required: true, default: ['x'] })
		editForm(f, 'default', undefined)
		editForm(f, 'required', false)
		expect(fromForm(f)).toEqual({ list: 'link' })
		editForm(f, 'unknown', 'x') // no such control: no change
		expect(fromForm(f)).toEqual({ list: 'link' })
	})

	it('reads type settings', () => {
		const def = { folder: 'Books', strict: 5, aliases: { author: ['by'] } }
		expect(entryValue(def, 'folder')).toBe('Books')
		expect(entryValue(def, 'strict')).toBe('')
		expect(entryValue(def, 'extends')).toBe('')
		expect(entryValue(def, 'aliases')).toBe('author: by')
	})
})

describe('renameReferences', () => {
	const files = {
		valueTypes: { rating: { number: [0, 10] }, ratings: { list: 'rating' }, other: 'string' },
		properties: {
			a: 'rating',
			b: { rating: true, default: 5 },
			c: { list: { rating: true } },
			title: 'string',
		},
		objects: {
			book: { properties: ['title', 'a'], required: ['title'] },
			film: { folder: 'Films', properties: ['a'] },
		},
	}

	it('renames a value type and every use of it', () => {
		expect(renameReferences(files, 'valueTypes', 'rating', 'score')).toEqual([
			{ file: 'valueTypes', entry: 'rating', name: 'score', value: { number: [0, 10] } },
			{ file: 'valueTypes', entry: 'ratings', name: 'ratings', value: { list: 'score' } },
			{ file: 'properties', entry: 'a', name: 'a', value: 'score' },
			{ file: 'properties', entry: 'b', name: 'b', value: { score: true, default: 5 } },
			{ file: 'properties', entry: 'c', name: 'c', value: { list: { score: true } } },
		])
	})

	it('renames a property and every object listing it', () => {
		expect(renameReferences(files, 'properties', 'title', 'name')).toEqual([
			{ file: 'properties', entry: 'title', name: 'name', value: 'string' },
			{
				file: 'objects',
				entry: 'book',
				name: 'book',
				value: { properties: ['name', 'a'], required: ['name'] },
			},
		])
	})

	it('refuses an existing name', () => {
		expect(() => renameReferences(files, 'properties', 'a', 'title')).toThrow(
			'`title` already exists.'
		)
	})
})

describe('when as text', () => {
	it('shows one condition per line', () => {
		expect(entryValue({ when: { franchise: ['A (F)', 'B'], format: 'film' } }, 'when')).toBe(
			'franchise: A (F), B\nformat: film'
		)
	})
	it('reads it back, one value as text, several as a list', () => {
		expect(whenFromText('franchise: A (F), B\nformat: film\n\nbad line')).toEqual({
			franchise: ['A (F)', 'B'],
			format: 'film',
		})
		expect(whenFromText('  ')).toEqual({})
	})
})
