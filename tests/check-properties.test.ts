import { describe, expect, it } from 'vitest'
import { checkNote } from '../src/core/check'
import { propertyTypes } from '../src/core/property-types'
import { parseSchemaFiles } from '../src/core/schema'
import type { CheckOptions, Frontmatter } from '../src/core/types'

const reg = parseSchemaFiles({
	valueTypes: {},
	properties: {
		rating: { number: [0, 10] },
		author: { string: true, aliases: ['writer'] },
		title: 'string',
		tags: { list: 'string' },
	},
	objects: {
		book: { strict: 'strict', properties: ['title'] },
		place: { strict: 'standard', properties: ['ghost'] },
	},
}).registry
const opts: CheckOptions = { typeKeys: ['type'], strictness: 'loose' }
const check = (fm: Frontmatter) => checkNote({ path: 'n.md', frontmatter: fm }, reg, opts)
const codes = (fm: Frontmatter) => check(fm).map((d) => d.code)

describe('properties on every note', () => {
	it('checks a defined property on an untyped note', () => {
		expect(codes({ rating: 15 })).toEqual(['invalid-value'])
	})
	it('ignores undefined properties on untyped notes', () => {
		expect(codes({ whatever: 1 })).toEqual([])
	})
	it('renames aliases on any note', () => {
		expect(codes({ writer: 'Ann' })).toEqual(['alias'])
	})
	it('an unlisted defined property is value-checked and reported by strictness', () => {
		expect(codes({ type: 'book', rating: 15 })).toEqual(['invalid-value', 'unknown-field'])
	})
	it('undefined listed property', () => {
		expect(codes({ type: 'place', ghost: 1 })).toEqual(['unknown-field'])
	})
	it('says object, not type', () => {
		expect(check({ type: 'boook' })[0].message).toBe('Unknown object `boook`.')
		expect(check({ type: 'book', rating: 1 })[0].message).toBe(
			'`rating` is not a property of `book`.'
		)
	})
	it('type-ignore silences a property on an untyped note', () => {
		expect(codes({ rating: 15, 'type-ignore': ['rating'] })).toEqual([])
	})
	it('property types come from properties', () => {
		expect(propertyTypes(reg)).toEqual({
			rating: 'number',
			author: 'text',
			title: 'text',
		})
	})
})
