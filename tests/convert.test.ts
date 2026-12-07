import { describe, expect, it } from 'vitest'
import type { ValueSpec } from '../src/core/types'
import { changeText, convertSchema, parseLegacySchema } from '../src/core/convert'

const raw = {
	kinds: { rating: { number: [0, 10] } },
	common: { fields: { icon: 'string' } },
	source: {
		strict: 'loose',
		fields: {
			title: 'string',
			rating: 'rating',
			sources: { list: 'string', required: true },
		},
	},
	comic: {
		extends: 'source',
		fields: { rating: 'rating', upc: 'string' },
		aliases: { upc: ['barcode'] },
	},
	place: { folder: 'Places', fields: { rating: { number: [1, 5] } } },
}

describe('convertSchema', () => {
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
			source: {
				strict: 'loose',
				properties: ['title', 'rating', 'sources'],
				required: ['sources'],
			},
			comic: { extends: 'source', properties: ['rating', 'upc'] },
			place: { folder: 'Places', properties: ['rating'] },
		})
	})

	it('lists every property whose rules change', () => {
		expect(convertSchema(raw).changes).toEqual([
			{
				property: 'rating',
				objects: ['place'],
				from: { kind: 'number', min: 1, max: 5 },
				to: { kind: 'number', min: 0, max: 10 },
			},
		])
	})

	it('a tie goes to the first declaration', () => {
		const tie = { a: { fields: { n: 'string' } }, b: { fields: { n: 'date' } } }
		expect(convertSchema(tie).files.properties).toEqual({ n: 'string' })
		expect(convertSchema(tie).changes.map((c) => c.objects)).toEqual([['b']])
	})

	it('a required field with nothing else becomes shorthand', () => {
		const r = convertSchema({ a: { fields: { t: { string: true, required: true } } } })
		expect(r.files.properties).toEqual({ t: 'string' })
		expect(r.files.objects).toEqual({ a: { properties: ['t'], required: ['t'] } })
	})

	it('keeps a default and merges aliases from several objects', () => {
		const r = convertSchema({
			a: { fields: { s: { enum: ['x', 'y'], default: 'x' } }, aliases: { s: 'old' } },
			b: { fields: { s: { enum: ['x', 'y'], default: 'x' } }, aliases: { s: ['old', 'older'] } },
		})
		expect(r.files.properties).toEqual({
			s: { enum: ['x', 'y'], default: 'x', aliases: ['old', 'older'] },
		})
		expect(r.changes).toEqual([])
	})

	it('copies a broken field so the parser reports it', () => {
		const r = parseLegacySchema({ a: { fields: { n: { number: 'lots' } } } })
		expect(r.errors).toEqual([
			'properties.yaml: n: `number` must be true or [min, max] (use null for an open end).',
		])
	})

	it('a schema with no disagreements checks the same', () => {
		const old = {
			book: { fields: { title: { string: true, required: true }, n: { number: [0, 5] } } },
		}
		expect(parseLegacySchema(old).registry.types.book.fields).toEqual({
			title: { spec: { kind: 'string' }, required: true },
			n: { spec: { kind: 'number', min: 0, max: 5 }, required: false },
		})
	})

	it('empty and non-map schemas', () => {
		expect(parseLegacySchema(null).errors).toEqual([])
		expect(parseLegacySchema(['x']).errors).toEqual([
			'Schema must be a map of type names to definitions.',
		])
	})
})

describe('changeText', () => {
	it('says what a property now accepts', () => {
		const [c] = convertSchema(raw).changes
		expect(changeText(c)).toBe('rating, in place: now number 0–10, was number 1–5')
		expect(
			changeText({
				property: 'x',
				objects: ['a', 'b'],
				from: { kind: 'list', of: { kind: 'enum', values: ['p', 'q'] } },
				to: { kind: 'list', of: { kind: 'string', pattern: '\\d+' } },
			})
		).toBe('x, in a and b: now list of text matching \\d+, was list of one of p, q')
		const s = (to: ValueSpec) =>
			changeText({ property: 'x', objects: ['a'], from: { kind: 'date' }, to })
		expect(s({ kind: 'boolean' })).toBe('x, in a: now checkbox, was date')
		expect(s({ kind: 'number' })).toBe('x, in a: now number, was date')
		expect(s({ kind: 'number', min: 2 })).toBe('x, in a: now number 2–…, was date')
		expect(s({ kind: 'link' })).toBe('x, in a: now link, was date')
		expect(s({ kind: 'link', target: 'person' })).toBe('x, in a: now link to person, was date')
		expect(s({ kind: 'string' })).toBe('x, in a: now text, was date')
	})
})
