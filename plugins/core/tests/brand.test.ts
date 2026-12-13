import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RuntimeStorageManager } from '@pluxum/runtime'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BrandAssetStore, sniffBrandImage } from '../src/brand'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
const ICO = new Uint8Array([0, 0, 1, 0, 1, 0, 16, 16])
const SVG = new TextEncoder().encode(
	'<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>',
)
const HTML = new TextEncoder().encode('<html><script>alert(1)</script></html>')

describe('brand images', () => {
	let root: string
	beforeEach(async () => {
		root = await mkdtemp(join(tmpdir(), 'pluxum-brand-'))
	})
	afterEach(async () => {
		await rm(root, { recursive: true, force: true })
	})

	it('sniffs types by content, never by name', () => {
		expect(sniffBrandImage(PNG)).toBe('image/png')
		expect(sniffBrandImage(ICO)).toBe('image/x-icon')
		expect(sniffBrandImage(SVG)).toBe('image/svg+xml')
		expect(sniffBrandImage(HTML)).toBeNull()
	})

	it('refuses types a slot does not take, disguised files and oversized ones', async () => {
		const storage = new RuntimeStorageManager({ type: 'local', rootDir: root }).forPlugin('core')
		const store = await BrandAssetStore.open(storage)
		expect(await store.write('social', SVG)).toMatch(/不支持/)
		expect(await store.write('logo', ICO)).toMatch(/不支持/)
		expect(await store.write('icon', HTML)).toMatch(/不支持/)
		expect(await store.write('icon', new Uint8Array(256 * 1024 + 1))).toMatch(/太大/)
		expect(await store.write('icon', ICO)).toBeNull()
		expect(store.url('social')).toBeNull()
	})
})
