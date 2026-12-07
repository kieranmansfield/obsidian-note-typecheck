import { describe, expect, it } from 'vitest'
import { checkValue } from '../src/core/check'
import { parseSchemaFiles, READY_MADE } from '../src/core/schema'

const files = (v: unknown, p: unknown, o: unknown) =>
	parseSchemaFiles({ valueTypes: v, properties: p, objects: o })

describe('parseSchemaFiles', () => {
	it('builds objects from properties', () => {
		const { registry, errors } = files(
			{ rating: { number: [0, 10] } },
			{ title: 'string', rating: 'rating', author: { link: 'person', aliases: ['writer'] } },
			{ book: { folder: 'Books', properties: ['title', 'rating', 'author'], required: ['title'] } }
		)
		expect(errors).toEqual([])
		expect(registry.types.book.fields.rating).toEqual({
			spec: { kind: 'number', min: 0, max: 10 },
			required: false,
		})
		expect(registry.types.book.fields.title.required).toBe(true)
		expect(registry.types.book.folder).toBe('Books')
		expect(registry.aliases).toEqual({ writer: 'author' })
	})

	it('missing files are empty', () => {
		expect(files(undefined, null, undefined).errors).toEqual([])
	})

	it('property and value type may share a name', () => {
		const r = files({ rating: { number: [0, 10] } }, { rating: 'rating', date: 'date' }, {})
		expect(r.errors).toEqual([])
		expect(r.registry.properties.date.spec).toEqual({ kind: 'date' })
		expect(r.registry.properties.rating.spec).toEqual({ kind: 'number', min: 0, max: 10 })
	})

	it('ready-made value types, and a file entry replaces one', () => {
		expect(files({}, { mail: 'email' }, {}).registry.properties.mail.spec.kind).toBe('string')
		const own = files({ phone: { string: true, pattern: '\\d+' } }, { tel: 'phone' }, {})
		expect(own.errors).toEqual([])
		expect(own.registry.properties.tel.spec).toEqual({ kind: 'string', pattern: '\\d+' })
	})

	it('shared lists properties every object may have', () => {
		const r = files({}, { icon: 'string' }, { shared: { properties: ['icon'] } })
		expect(r.errors).toEqual([])
		expect(r.registry.shared?.fields.icon.spec).toEqual({ kind: 'string' })
		expect(r.registry.types.shared).toBeUndefined()
	})

	it('extends inherits properties and required', () => {
		const r = files(
			{},
			{ title: 'string', upc: 'string' },
			{
				source: { properties: ['title'], required: ['title'] },
				comic: { extends: 'source', properties: ['upc'] },
			}
		)
		expect(r.errors).toEqual([])
		expect(Object.keys(r.registry.types.comic.fields)).toEqual(['title', 'upc'])
		expect(r.registry.types.comic.fields.title.required).toBe(true)
	})

	it('keeps a property default', () => {
		const r = files({}, { status: { enum: ['a', 'b'], default: 'a' } }, {})
		expect(r.registry.properties.status.default).toBe('a')
	})

	it('reports schema errors', () => {
		const r = files(
			{ string: { number: true } },
			{ a: 'nope', b: { string: true, required: true } },
			{ book: { properties: ['a', 'zzz'], required: ['title'] }, shared: { folder: 'X' } }
		)
		expect(r.errors).toEqual([
			'value-types.yaml: string: shadows a built-in kind.',
			'properties.yaml: a: unknown kind `nope`.',
			'properties.yaml: b: `required` belongs on objects, not properties.',
			'objects.yaml: book: unknown property `zzz`.',
			'objects.yaml: shared: `folder` does not apply to shared.',
			"objects.yaml: book: `required` lists `title`, which the object doesn't list.",
		])
	})

	it('an alias that is also a property is an error', () => {
		const r = files({}, { a: { string: true, aliases: ['b'] }, b: 'string' }, {})
		expect(r.errors).toEqual(['properties.yaml: a: alias `b` is also a property.'])
	})
})

describe('ready-made value types', () => {
	const ok = (name: string, v: string) => checkValue(READY_MADE[name], v).ok
	it('email', () => {
		expect(ok('email', 'a@b.co')).toBe(true)
		expect(ok('email', 'a@b')).toBe(false)
		expect(ok('email', 'a b@c.d')).toBe(false)
	})
	it('url', () => {
		expect(ok('url', 'https://x.y/z')).toBe(true)
		expect(ok('url', 'x.y')).toBe(false)
	})
	it('phone', () => {
		expect(ok('phone', '+44 (0)20 7946-0958')).toBe(true)
		expect(ok('phone', '12-34')).toBe(false)
	})
	it('latlng', () => {
		expect(ok('latlng', '51.5, -0.12')).toBe(true)
		expect(ok('latlng', '-90,180')).toBe(true)
		expect(ok('latlng', '91, 0')).toBe(false)
		expect(ok('latlng', '0, 181')).toBe(false)
	})
})
