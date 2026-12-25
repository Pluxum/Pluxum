import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { compareOrigins, parseOrigin, type PluginOrigin } from '../src/installer/origin.ts'
import { readSourceRepository } from '../src/installer/provenance.ts'
import {
	DEFAULT_SAFETY_LIST_SOURCE,
	parseSafetyListEnv,
	PluginSafetyList,
} from '../src/installer/safety-list.ts'
import { advisory, startFakeMarket, type FakeMarket } from './helpers/safety-fixture.ts'

const NOW = Date.UTC(2026, 11, 22)

let market: FakeMarket
let dir: string
let warnings: string[]

beforeEach(async () => {
	market = await startFakeMarket()
	dir = await mkdtemp(resolve(tmpdir(), 'pluxum-safety-'))
	warnings = []
})
afterEach(async () => {
	await market.close()
	await rm(dir, { recursive: true, force: true })
})

const cacheFile = () => resolve(dir, 'safety/list.jws')
const open = (keys = market.source.keys) =>
	new PluginSafetyList({
		url: market.source.url,
		keys,
		cacheFile: cacheFile(),
		warn: (message) => warnings.push(message),
		now: () => NOW,
	})

describe('PluginSafetyList', () => {
	it('matches releases by package and range, worst first', async () => {
		await market.publish({
			sequence: 1,
			advisories: [
				advisory({ id: 'A', package: 'bad', versions: '*', level: 'abandoned' }),
				advisory({ id: 'B', package: 'bad', versions: '>=1.2.0 <1.3.0', level: 'malicious' }),
			],
		})
		const list = open()
		expect(await list.refresh()).toBe(true)
		const ids = (name: string, version: string) =>
			list.advisoriesFor(name, version).map(({ id }) => id)
		expect(ids('bad', '1.2.5')).toEqual(['B', 'A'])
		expect(ids('bad', '1.2.5-beta.1')).toEqual(['B', 'A'])
		expect(ids('bad', '1.3.0')).toEqual(['A'])
		expect(ids('good', '1.2.5')).toEqual([])
		expect(list.status()).toMatchObject({ sequence: 1, expired: false, error: null })
	})

	it('asks again with the ETag and keeps what it has when nothing is new or the market is down', async () => {
		await market.publish({ sequence: 1, advisories: [advisory({ package: 'bad' })] })
		const list = open()
		await list.refresh()
		expect(await list.refresh()).toBe(false)
		expect(market.answers).toEqual([200, 304])
		market.serve(null)
		expect(await list.refresh()).toBe(false)
		expect(list.status().error).toContain('503')
		expect(list.advisoriesFor('bad', '1.0.0')).toHaveLength(1)

		// The next process starts from the file, without the market.
		const next = open()
		await next.load()
		expect(next.advisoriesFor('bad', '1.0.0')).toHaveLength(1)
		expect(next.status()).toMatchObject({ sequence: 1, checkedAt: null })
	})

	it('refuses lists that are older, unsigned by a known key, or not safety lists', async () => {
		const list = open()
		await market.publish({ sequence: 5, advisories: [advisory({ package: 'bad' })] })
		await list.refresh()
		const refused = async (body: string, message: string) => {
			market.serve(body)
			expect(await list.refresh()).toBe(false)
			expect(list.status().error).toContain(message)
			expect(list.advisoriesFor('bad', '1.0.0')).toHaveLength(1)
		}
		await refused(await market.sign({ sequence: 4 }), 'already has 5')
		await refused(await market.sign({ sequence: 5 }), 'already has 5')
		await refused(await market.sign({ sequence: 6 }, { kid: 'other' }), 'unknown key')
		await refused(await market.sign({ sequence: 6 }, { typ: 'JWT' }), 'not a safety list')
		await refused(await market.sign({ sequence: 6, format: 2 }), 'cannot be read')
		const [header, , signature] = (await market.sign({ sequence: 6 })).split('.')
		const forged = Buffer.from(JSON.stringify({ sequence: 7 })).toString('base64url')
		await refused(`${header}.${forged}.${signature}`, 'signature verification failed')

		const stranger = await startFakeMarket()
		await refused(await stranger.sign({ sequence: 6 }), 'signature verification failed')
		await stranger.close()

		// And a cached file someone edited counts for nothing.
		await writeFile(cacheFile(), (await readFile(cacheFile(), 'utf8')).replace('.', '.x'))
		const next = open()
		await next.load()
		expect(next.status().sequence).toBeNull()
		expect(warnings).toContain('The cached plugin safety list is unusable')
	})

	it('skips entries it does not understand and keeps the rest', async () => {
		await market.publish({
			sequence: 1,
			advisories: [
				advisory({ package: 'new', level: 'quantum' }),
				advisory({ package: 'odd', versions: 'not a range' }),
				advisory({ package: 'bad' }),
			],
		})
		const list = open()
		await list.refresh()
		expect(list.advisoriesFor('bad', '1.0.0')).toHaveLength(1)
		expect(list.advisoriesFor('new', '1.0.0')).toEqual([])
		expect(warnings).toEqual(['The plugin safety list has entries this version cannot read'])
	})

	it('vouches only for the reviewed tarball, and only until the list expires', async () => {
		const reviewed = [{ package: 'good', version: '1.0.0', integrity: 'sha512-abc' }]
		await market.publish({ sequence: 1, reviewed, advisories: [advisory({ package: 'bad' })] })
		const list = open()
		await list.refresh()
		expect(list.isReviewed('good', '1.0.0', 'sha512-abc')).toBe(true)
		expect(list.isReviewed('good', '1.0.0', 'sha512-other')).toBe(false)
		expect(list.isReviewed('good', '1.0.1', 'sha512-abc')).toBe(false)

		await market.publish({
			sequence: 2,
			reviewed,
			advisories: [advisory({ package: 'bad' })],
			expiresAt: '2026-12-21T23:00:00Z',
		})
		await list.refresh()
		expect(list.status().expired).toBe(true)
		expect(list.isReviewed('good', '1.0.0', 'sha512-abc')).toBe(false)
		expect(list.advisoriesFor('bad', '1.0.0')).toHaveLength(1)
	})

	it('defaults to the official registry, supports opt-out, and validates custom overrides', () => {
		const key = Buffer.alloc(32, 1).toString('base64url')
		const url = 'https://market.example/safety.jws'
		expect(parseSafetyListEnv({})).toEqual(DEFAULT_SAFETY_LIST_SOURCE)
		expect(parseSafetyListEnv({ PLUXUM_SAFETY_LIST_URL: 'none' })).toBeUndefined()
		expect(parseSafetyListEnv({ PLUXUM_SAFETY_LIST_URL: 'OFF' })).toBeUndefined()
		expect(parseSafetyListEnv({ PLUXUM_SAFETY_LIST_URL: 'false' })).toBeUndefined()
		expect(
			parseSafetyListEnv({
				PLUXUM_SAFETY_LIST_URL: url,
				PLUXUM_SAFETY_LIST_KEYS: `a:${key}, b:${key}`,
			}),
		).toEqual({ url, keys: { a: key, b: key } })
		expect(() => parseSafetyListEnv({ PLUXUM_SAFETY_LIST_URL: url })).toThrow('KEYS')
		expect(() => parseSafetyListEnv({ PLUXUM_SAFETY_LIST_KEYS: `a:${key}` })).toThrow('URL')
		expect(() =>
			parseSafetyListEnv({ PLUXUM_SAFETY_LIST_URL: url, PLUXUM_SAFETY_LIST_KEYS: 'a:short' }),
		).toThrow('KEYS')
	})
})

const kinds = (previous: PluginOrigin | null, current: PluginOrigin) =>
	compareOrigins(previous, current).map(({ kind }) => kind)

const field = (last: number, text: string) => {
	const body = Buffer.from(text)
	const length = body.length < 128 ? [body.length] : [0x81, body.length]
	return {
		oid: { id: [1, 3, 6, 1, 4, 1, 57264, 1, last] },
		value: Buffer.concat([Buffer.from([0x0c, ...length]), body]),
	}
}

describe('plugin origins', () => {
	const repository = { url: 'https://github.com/a/p', id: '1', ownerId: '10' }
	const built: PluginOrigin = { publisher: 'GitHub Actions', repository }
	const manual: PluginOrigin = { publisher: 'alice', repository: null }
	it('accepts the same repository, whatever it is called and whoever published', () => {
		expect(kinds(built, built)).toEqual([])
		expect(kinds(built, { ...built, publisher: 'alice' })).toEqual([])
		const renamed = { ...repository, url: 'https://github.com/a/renamed' }
		expect(kinds(built, { ...built, repository: renamed })).toEqual([])
		expect(kinds(manual, manual)).toEqual([])
		expect(kinds(manual, { ...built, publisher: 'alice' })).toEqual([])
		expect(kinds(null, built)).toEqual([])
	})

	it('reports a repository that is another one behind the same name, a new owner, or none', () => {
		const at = (change: object) => ({ ...built, repository: { ...repository, ...change } })
		expect(kinds(built, at({ id: '2' }))).toEqual(['repository-changed'])
		expect(kinds(built, at({ ownerId: '11' }))).toEqual(['repository-changed'])
		expect(kinds(built, manual)).toEqual(['provenance-lost', 'publisher-changed'])
		expect(kinds(manual, { ...manual, publisher: 'mallory' })).toEqual(['publisher-changed'])
		expect(kinds(manual, built)).toEqual(['publisher-changed'])
	})

	it('reads the repository out of certificate extensions', () => {
		const long = `https://github.com/${'a'.repeat(39)}/${'b'.repeat(100)}`
		expect(readSourceRepository([field(12, long), field(15, '1'), field(17, '10')])).toEqual({
			url: long,
			id: '1',
			ownerId: '10',
		})
		expect(readSourceRepository([field(12, 'https://gitlab.com/a/b')])).toEqual({
			url: 'https://gitlab.com/a/b',
			id: null,
			ownerId: null,
		})
		expect(readSourceRepository([])).toBeUndefined()
	})

	it('survives the database, including rows from before', () => {
		expect(parseOrigin(JSON.parse(JSON.stringify(built)))).toEqual(built)
		expect(parseOrigin(null)).toBeNull()
	})
})
