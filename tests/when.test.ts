import { describe, expect, it } from 'vitest'
import { checkNote } from '../src/core/check'
import { parseSchemaFiles } from '../src/core/schema'
import type { CheckOptions, Frontmatter } from '../src/core/types'

const SW = ['Star Wars (Franchise)', 'Star Wars Legends (Franchise)']

const schema = parseSchemaFiles({
	valueTypes: {},
	properties: {
		title: 'string',
		format: 'string',
		franchise: { list: 'string' },
		era: 'string',
		timeline: 'string',
		phase: 'string',
	},
	objects: {
		source: { properties: ['title', 'format', 'franchise'] },
		film: { properties: [] },
		book: { properties: [] },
		'star-wars': { when: { franchise: SW }, properties: ['franchise', 'era', 'timeline'] },
		'sw-film': {
			extends: 'film',
			when: { franchise: SW },
			properties: ['era', 'timeline'],
			required: ['era', 'timeline'],
		},
		'mcu-film': { extends: 'film', when: { franchise: 'MCU (Franchise)' }, properties: ['phase'] },
		'sw-saga': {
			extends: 'sw-film',
			when: { title: 'Skywalker' },
			properties: ['phase'],
			required: ['phase'],
		},
	},
})
const reg = schema.registry
const opts: CheckOptions = { typeKeys: ['type', 'format'], strictness: 'strict' }
const check = (fm: Frontmatter) => checkNote({ path: 'n.md', frontmatter: fm }, reg, opts)
const codes = (fm: Frontmatter) => check(fm).map((d) => `${d.code} ${d.field}`)
const without = (fm: Frontmatter, key: string) => {
	const copy = { ...fm }
	delete copy[key]
	return copy
}

const swFilm: Frontmatter = {
	type: 'source',
	format: 'film',
	franchise: ['[[Star Wars (Franchise)]]'],
	era: 'Rebellion',
	timeline: '0 ABY',
}

describe('objects that apply by `when`', () => {
	it('parses without errors', () => {
		expect(schema.errors).toEqual([])
	})

	it('applies a subtype on top of its parent when the condition holds', () => {
		expect(codes(swFilm)).toEqual([])
		expect(codes(without(swFilm, 'timeline'))).toEqual(['missing-required timeline'])
	})

	it('does not apply without its parent', () => {
		// a Star Wars book is not a film: sw-film's required properties don't apply
		const book = { ...without(swFilm, 'timeline'), format: 'book' }
		expect(codes(book)).toEqual([])
	})

	it('does not apply when the condition fails', () => {
		const mcu = { type: 'source', format: 'film', franchise: ['[[MCU (Franchise)]]'], era: 'x' }
		// era is listed only by the Star Wars objects, so strict flags it
		expect(codes(mcu)).toEqual(['unknown-field era'])
	})

	it('applies an object without extends to any matching note, even with no object', () => {
		expect(codes({ franchise: ['[[Star Wars (Franchise)]]'], era: 5 })).toEqual([
			'invalid-value era',
		])
		expect(codes({ franchise: ['[[Star Wars (Franchise)]]'], phase: 'One' })).toEqual([
			'unknown-field phase',
		])
	})

	it('matches links with a path, an alias or a heading, ignoring case', () => {
		for (const link of [
			'[[Lore/Star Wars (Franchise)|SW]]',
			'[[star wars legends (franchise)#Books]]',
			'Star Wars (Franchise)',
		]) {
			expect(codes({ ...without(swFilm, 'timeline'), franchise: [link] })).toEqual([
				'missing-required timeline',
			])
		}
	})

	it('chains: a when-subtype of a when-object applies once its parent does', () => {
		expect(codes({ ...swFilm, title: 'Skywalker' })).toEqual(['missing-required phase'])
		expect(codes({ ...swFilm, title: 'Andor' })).toEqual([])
	})

	it('can still be named directly', () => {
		expect(codes({ type: 'sw-film', era: 'x', timeline: 'y' })).toEqual([])
	})

	it('is not inherited by subtypes', () => {
		expect(reg.types['sw-saga'].when).toEqual({ title: ['skywalker'] })
	})
})

describe('`when` schema errors', () => {
	const errors = (objects: unknown) =>
		parseSchemaFiles({ valueTypes: {}, properties: { a: 'string' }, objects }).errors

	it('must be a map of names to text or lists of text', () => {
		expect(errors({ x: { when: 'a' } })).toEqual([
			'objects.yaml: x: `when` must map property names to a value or a list of values.',
		])
		expect(errors({ x: { when: { a: [{ b: 1 }] } } })).toEqual([
			'objects.yaml: x: `when` must map property names to a value or a list of values.',
		])
		expect(errors({ x: { when: { a: [] } } })).toEqual([
			'objects.yaml: x: `when` must map property names to a value or a list of values.',
		])
	})

	it('does not apply to shared', () => {
		expect(errors({ shared: { when: { a: 'b' } } })).toEqual([
			'objects.yaml: shared: `when` does not apply to shared.',
		])
	})
})
