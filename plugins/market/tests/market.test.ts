import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import {
	CORE_MIGRATIONS_DIR,
	ForumApiPlugin,
	ForumCorePlugin,
	type Authentication,
	type ForumAuth,
} from '@pluxum/core'
import {
	createNpmRegistryClient,
	parseSafetyListEnv,
	PluginSafetyList,
	searchMarket,
} from '@pluxum/runtime'
import { createTestRuntime } from '@pluxum/runtime/testing'
import { definePlugin } from '@pluxum/sdk'
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import {
	packTgz,
	sha512Sri,
	startFakeNpmRegistry,
	type FakeNpmRegistry,
	type TarEntry,
} from '../../../packages/runtime/tests/helpers/npm-fixture.ts'
import type {
	Catalog,
	LookupPackage,
	PackageStatus,
	PluginDetail,
	PluginReadme,
	RecallPreview,
	Registered,
	ReviewDesk,
} from '../src/contract.ts'
import {
	ForumMarketPlugin,
	MARKET_EXT_ID,
	MARKET_MIGRATIONS_DIR,
	SAFETY_LIST_FILE,
	type MarketRemotes,
} from '../src/index.ts'

const ORIGIN = 'https://market.test'
const NAME = 'pluxum-plugin-hello'
const PREDICATE = 'https://slsa.dev/provenance/v1'
const LIST_PATH = `/api/forum/ext/${MARKET_EXT_ID}/files/${SAFETY_LIST_FILE}`
const HOUR = 60 * 60 * 1000

class FakeAuth extends definePlugin({ id: 'auth', provides: 'auth' }) {
	override setup(): ForumAuth {
		const fake = {
			authenticate: (request: Request): Promise<Authentication> => {
				const user = request.headers.get('x-test-user')
				return Promise.resolve(
					user === null ? { status: 'guest' } : { status: 'authenticated', userId: user },
				)
			},
			allowsOrigin: () => true,
			loginAvailable: () => false,
			providerLabel: () => null,
			providerLabelI18n: () => undefined,
			passwordLoginAvailable: () => false,
			publicOrigin: () => ORIGIN,
		}
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only what these routes call
		return fake as unknown as ForumAuth
	}
}

let registry: FakeNpmRegistry
let github: Awaited<ReturnType<typeof generateKeyPair>>
let clock: number
/** What OSV answers, by `name@version`. */
const vulns = new Map<string, readonly string[]>()
const osvFail = new Set<string>()
let osvDown = false
let remotes: MarketRemotes
let market: ForumMarketPlugin
const cleanups: Array<() => Promise<unknown>> = []

class TestMarket extends ForumMarketPlugin {
	protected override createRemotes(): MarketRemotes {
		// oxlint-disable-next-line typescript/no-this-alias, unicorn/no-this-assignment -- the runtime makes the instance
		market = this
		return remotes
	}
	protected override now(): number {
		return clock
	}
}

interface Release {
	readonly pluginId?: string
	readonly repositoryId?: string | null
	readonly publisher?: string
	readonly capabilities?: object
	readonly at?: string
	readonly files?: readonly TarEntry[]
	readonly directory?: string
	readonly engine?: string
}

function publish(version: string, options: Release = {}, name = NAME): string {
	const tarball = packTgz([
		{
			path: 'package/package.json',
			content: JSON.stringify({
				name,
				version,
				description: 'Says hello',
				type: 'module',
				repository: { type: 'git', directory: options.directory },
				pluxum: {
					id: options.pluginId ?? 'hello',
					engine: options.engine ?? '^1.0.0',
					title: { 'zh-CN': '问候', en: 'Greeter' },
					capabilities: options.capabilities,
				},
			}),
		},
		{ path: 'package/dist/server.mjs', content: '' },
		...(options.files ?? []),
	])
	const { repositoryId = '100' } = options
	const statement = {
		predicateType: PREDICATE,
		subject: [
			{
				name: `pkg:npm/${name.replace('@', '%40')}@${version}`,
				digest: {
					sha512: Buffer.from(sha512Sri(tarball).slice('sha512-'.length), 'base64').toString('hex'),
				},
			},
		],
	}
	registry.publish(name, version, tarball, {
		publisher: options.publisher ?? 'GitHub Actions',
		publishedAt: options.at ?? '2026-12-20T00:00:00.000Z',
		attestations:
			repositoryId === null
				? undefined
				: [
						{
							predicateType: PREDICATE,
							bundle: {
								repositoryId,
								verificationMaterial: {},
								dsseEnvelope: {
									payload: Buffer.from(JSON.stringify(statement)).toString('base64'),
								},
							},
						},
					],
	})
	return sha512Sri(tarball)
}

const token = (repositoryId = '100', audience = ORIGIN) =>
	new SignJWT({
		repository: 'acme/hello',
		repository_id: repositoryId,
		repository_owner_id: '7',
	})
		.setProtectedHeader({ alg: 'RS256', kid: 'gh' })
		.setIssuer('https://token.actions.githubusercontent.com')
		.setAudience(audience)
		.setExpirationTime('5m')
		.sign(github.privateKey)

async function setUp() {
	const harness = await createTestRuntime()
	cleanups.push(() => harness.close())
	harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
	harness.register(FakeAuth)
	harness.register(ForumApiPlugin)
	harness.register(TestMarket, { migrations: MARKET_MIGRATIONS_DIR })
	await harness.runtime.startAll()
	expect(harness.runtime.getState('market')).toMatchObject({ status: 'running' })
	const core = harness.runtime.getService('forum')
	if (!core) throw new Error('the forum service is not active')
	const userOf = async (name: string) =>
		(await core.ensureUser({ subject: `test:${name}`, displayName: name })).unwrap().id
	const admin = await userOf('admin')
	;(await core.grantRole(admin, 'admin')).unwrap()
	const alice = await userOf('alice')

	const call = async (action: string, body?: object, user?: string) => {
		const response = await harness.request(`/api/forum/ext/${MARKET_EXT_ID}/${action}`, {
			method: body ? 'POST' : 'GET',
			headers: {
				...(body ? { 'content-type': 'application/json' } : {}),
				...(user === undefined ? {} : { 'x-test-user': user }),
			},
			body: body && JSON.stringify(body),
		})
		return { status: response.status, body: await response.json() }
	}
	const read = async <T>(action: string, user?: string): Promise<T> => {
		const answer = await call(action, undefined, user)
		expect(answer).toMatchObject({ status: 200 })
		return answer.body
	}
	const register = async (name = NAME, jwt?: string) =>
		call('register', { package: name, token: jwt ?? (await token()) })
	const ids = async () =>
		(await read<Catalog>('search')).items.map(({ id, version }) => `${id}@${version}`)
	const desk = () => read<ReviewDesk>('desk', admin)
	const decide = (version: string, approve: boolean) =>
		call('decide', { package: NAME, version, approve }, admin)
	/** Lists 1.0.0 with a reviewer's approval. */
	const listFirst = async (options: Release = {}) => {
		const integrity = publish('1.0.0', options)
		expect(await register()).toMatchObject({ status: 200, body: { status: 'held' } })
		expect(await decide('1.0.0', true)).toMatchObject({ status: 200 })
		return integrity
	}
	/** The list as another forum reads it. */
	const forumList = async () => {
		const { safetyList } = await desk()
		if (!safetyList) throw new Error('no safety list')
		const dir = await mkdtemp(resolve(tmpdir(), 'pluxum-market-test-'))
		cleanups.push(() => rm(dir, { recursive: true, force: true }))
		const response = await harness.request(LIST_PATH)
		const source = parseSafetyListEnv({
			PLUXUM_SAFETY_LIST_URL: `${ORIGIN}${LIST_PATH}`,
			PLUXUM_SAFETY_LIST_KEYS: safetyList.key,
		})
		if (!source) throw new Error('no source')
		const cacheFile = resolve(dir, 'list.jws')
		await writeFile(cacheFile, await response.text())
		const list = new PluginSafetyList({
			...source,
			cacheFile,
			now: () => clock,
			warn: (message, context) => {
				throw new Error(`${message} ${JSON.stringify(context)}`)
			},
		})
		await list.load()
		return list
	}
	return { harness, call, read, register, ids, desk, decide, listFirst, forumList, admin, alice }
}

beforeAll(async () => {
	registry = await startFakeNpmRegistry()
	github = await generateKeyPair('RS256', { extractable: true })
	const jwk = await exportJWK(github.publicKey)
	remotes = {
		fetch: async (url, init) => {
			if (!url.startsWith('https://api.osv.dev/')) return fetch(url, init)
			if (osvDown) return new Response(null, { status: 503 })
			const query = JSON.parse(typeof init?.body === 'string' ? init.body : '')
			const key = `${query.package.name}@${query.version}`
			if (osvFail.has(key)) return new Response(null, { status: 500 })
			const found = vulns.get(key) ?? []
			return Response.json({ vulns: found.map((id) => ({ id, summary: `About ${id}` })) })
		},
		registryUrl: registry.url,
		registry: createNpmRegistryClient({ registry: registry.url }),
		verify: async (bundle) => ({
			issuer: 'https://token.actions.githubusercontent.com',
			subject: 'https://github.com/acme/hello/.github/workflows/release.yml@refs/heads/main',
			repository: {
				url: 'https://github.com/acme/hello',
				id: String(Reflect.get(Object(bundle), 'repositoryId')),
				ownerId: '7',
			},
		}),
		githubKeys: createLocalJWKSet({ keys: [{ ...jwk, kid: 'gh', alg: 'RS256' }] }),
	}
})
afterAll(() => registry.close())
beforeEach(async () => {
	clock = Date.UTC(2026, 11, 22)
	vulns.clear()
	osvFail.clear()
	osvDown = false
	await registry.close()
	registry = await startFakeNpmRegistry()
	remotes = {
		...remotes,
		registryUrl: registry.url,
		registry: createNpmRegistryClient({ registry: registry.url }),
	}
})
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).toReversed()) {
		// oxlint-disable-next-line no-await-in-loop -- in order
		await cleanup()
	}
})

describe('listing a package', () => {
	it('waits for a person the first time, then shows it with its reviewed mark', async () => {
		const { read, register, ids, desk, decide } = await setUp()
		publish('1.0.0', { capabilities: { network: ['api.example.com'] } })
		const answer = await register()
		expect(answer).toMatchObject({
			status: 200,
			body: {
				id: 'hello',
				version: '1.0.0',
				status: 'held',
				findings: [{ code: 'first-release' }],
			} satisfies Partial<Registered>,
		})
		expect(await ids()).toEqual([])
		expect((await desk()).held).toMatchObject([{ version: '1.0.0', previous: null }])
		expect(await decide('1.0.0', true)).toMatchObject({ status: 200 })
		expect(await ids()).toEqual(['hello@1.0.0'])
		expect((await read<Catalog>('search?q=greet%20HELLO')).total).toBe(1)
		expect((await read<Catalog>('search?q=nothing')).total).toBe(0)
		expect(await read<PluginDetail>('plugin?id=hello')).toMatchObject({
			package: NAME,
			description: 'Says hello',
			reviewed: true,
			repositoryUrl: 'https://github.com/acme/hello',
			capabilities: { network: ['api.example.com'] },
			versions: [{ version: '1.0.0', reviewed: true }],
		})
	})

	it('answers in the shape other forums read', async () => {
		const { harness, listFirst } = await setUp()
		await listFirst()
		const server = createServer((request, response) => {
			void (async () => {
				const answer = await harness.request(request.url ?? '')
				response.statusCode = answer.status
				response.end(await answer.text())
			})()
		})
		await new Promise<void>((done) => {
			server.listen(0, '127.0.0.1', done)
		})
		cleanups.push(async () => server.close())
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a TCP server has a port
		const { port } = server.address() as AddressInfo
		expect(await searchMarket(`http://127.0.0.1:${port}`, { q: '问候', page: 1 })).toMatchObject({
			total: 1,
			items: [{ id: 'hello', package: NAME, version: '1.0.0', reviewed: true, compatible: true }],
		})
	})

	it('accepts only the repository that built the package', async () => {
		const { register, desk } = await setUp()
		publish('1.0.0')
		expect(await register(NAME, await token('999'))).toMatchObject({ status: 403 })
		expect(await register(NAME, await token('100', 'https://other.test'))).toMatchObject({
			status: 403,
		})
		expect(await register(NAME, 'nonsense')).toMatchObject({ status: 403 })
		expect((await desk()).held).toEqual([])
	})

	it('refuses packages without provenance, other packages, and taken plugin IDs', async () => {
		const { register, listFirst } = await setUp()
		publish('1.0.0', { repositoryId: null }, 'pluxum-plugin-bare')
		const bare = await register('pluxum-plugin-bare')
		expect(bare.status).toBe(422)
		expect(JSON.stringify(bare.body)).toContain('no-provenance')
		publish('1.0.0', { engine: 'soon' }, 'pluxum-plugin-odd')
		expect(JSON.stringify((await register('pluxum-plugin-odd')).body)).toContain('pluxum.engine')
		expect((await register('pluxum-plugin-missing')).status).toBe(422)
		await listFirst()
		publish('1.0.0', {}, 'pluxum-plugin-copycat')
		expect(JSON.stringify((await register('pluxum-plugin-copycat')).body)).toContain('is taken')
	})

	it('lets the author take it off and list it again', async () => {
		const { call, ids, listFirst, register } = await setUp()
		await listFirst()
		const foreign = { package: NAME, token: await token('999') }
		expect(await call('withdraw', foreign)).toMatchObject({ status: 404 })
		expect(await ids()).toEqual(['hello@1.0.0'])
		expect(await call('withdraw', { package: NAME, token: await token() })).toMatchObject({
			status: 200,
		})
		expect(await ids()).toEqual([])
		expect(await register()).toMatchObject({ status: 200, body: { status: 'listed' } })
		expect(await ids()).toEqual(['hello@1.0.0'])
	})

	it('lets unapproved packages share a plugin ID until one is approved, and releases on reject or withdraw', async () => {
		const { call, register, admin } = await setUp()
		const squatter = 'pluxum-plugin-squatter'
		const real = 'pluxum-plugin-real'
		publish('1.0.0', { pluginId: 'shared', repositoryId: '100' }, squatter)
		publish('1.0.0', { pluginId: 'shared', repositoryId: '200' }, real)

		expect(await register(squatter, await token('100'))).toMatchObject({
			status: 200,
			body: { status: 'held' },
		})
		// Second unapproved package can coexist with the same plugin ID.
		expect(await register(real, await token('200'))).toMatchObject({
			status: 200,
			body: { status: 'held' },
		})

		// First approval claims the ID; second approval conflicts.
		expect(
			await call('decide', { package: real, version: '1.0.0', approve: true }, admin),
		).toMatchObject({
			status: 200,
		})
		expect(
			await call('decide', { package: squatter, version: '1.0.0', approve: true }, admin),
		).toMatchObject({ status: 409 })

		// Rejecting the approved version releases the ID claim.
		expect(
			await call('decide', { package: real, version: '1.0.0', approve: false }, admin),
		).toMatchObject({ status: 200 })
		expect(
			await call('decide', { package: squatter, version: '1.0.0', approve: true }, admin),
		).toMatchObject({ status: 200 })

		// Withdrawing also releases the ID claim.
		expect(await call('withdraw', { package: squatter, token: await token('100') })).toMatchObject({
			status: 200,
		})
		expect(
			await call('decide', { package: real, version: '1.0.0', approve: true }, admin),
		).toMatchObject({ status: 200 })
	})
})

const readmeOf = (read: Awaited<ReturnType<typeof setUp>>['read']) =>
	read<PluginReadme>('readme?id=hello')
const readmeFile = (content: string): TarEntry => ({ path: 'package/README.md', content })

describe('the README of a plugin', () => {
	it('is shown as safe HTML, with links and images into the repository', async () => {
		const { read, listFirst } = await setUp()
		await listFirst({
			directory: 'packages/hello',
			files: [
				readmeFile(
					[
						'# Hello',
						'one\ntwo [guide](docs/a.md) [top](/LICENSE) [part](#use) [bad](javascript:alert(1))',
						'[![build](https://img.shields.io/x.svg)](https://ci.example/x) ![shot](./shot.png)',
						'<div align="center"><img src="https://github.com/acme/hello/blob/main/a.png" width="80" onerror="x()"></div>',
						'<script>alert(1)</script><a href="https://x.example" onclick="x()" style="color:red">x</a>',
						'- [x] done',
					].join('\n\n'),
				),
			],
		})
		const { html, truncated } = await readmeOf(read)
		expect(truncated).toBe(false)
		const attributes = 'target="_blank" rel="nofollow ugc noopener"'
		const blob = 'https://github.com/acme/hello/blob/HEAD'
		expect(html).toContain('<h2>Hello</h2>')
		expect(html).toContain('one\ntwo')
		expect(html).toContain(`<a href="${blob}/packages/hello/docs/a.md" ${attributes}>guide</a>`)
		expect(html).toContain(`<a href="${blob}/LICENSE" ${attributes}>top</a>`)
		expect(html).toContain(`<a href="${blob}/packages/hello/README.md#use" ${attributes}>part</a>`)
		expect(html).toContain('<span>bad</span>')
		expect(html).toContain(`<a href="https://ci.example/x" ${attributes}><span>build</span></a>`)
		expect(html).toContain(
			'src="https://raw.githubusercontent.com/acme/hello/HEAD/packages/hello/shot.png"',
		)
		expect(html).toContain('src="https://github.com/acme/hello/raw/main/a.png" alt="" width="80"')
		expect(html).toMatch(/<input type="checkbox" disabled(?:="")? checked(?:="")? ?\/?>/)
		expect(html).not.toMatch(/script|onerror|onclick|style=|shields|javascript/)
	})

	it('is missing without one, and cut when it is very long', async () => {
		const { read, listFirst, call } = await setUp()
		await listFirst()
		expect(await readmeOf(read)).toEqual({ html: null, truncated: false })
		expect(await call('readme?id=nope')).toMatchObject({ status: 404 })
		publish('1.1.0', {
			at: '2026-12-22T00:00:00.000Z',
			files: [readmeFile('word '.repeat(20_000))],
		})
		await market.poll()
		const { html, truncated } = await readmeOf(read)
		expect(truncated).toBe(true)
		expect(html?.length).toBeLessThan(70_000)
	})

	it('is read later for versions listed before READMEs were kept', async () => {
		const { harness, read, listFirst } = await setUp()
		await listFirst({ files: [readmeFile('Hi there')] })
		await harness.db.execute('DELETE FROM "plugin_market"."readmes"')
		await market.poll()
		expect((await readmeOf(read)).html).toBe('<p>Hi there</p>')
	})
})

describe('new versions', () => {
	it('lists one that changes nothing by itself, without calling it reviewed', async () => {
		const { ids, read, listFirst } = await setUp()
		await listFirst()
		publish('1.1.0', { at: '2026-12-21T00:00:00.000Z' })
		await market.poll()
		expect(await ids()).toEqual(['hello@1.1.0'])
		expect(await read<PluginDetail>('plugin?id=hello')).toMatchObject({
			reviewed: false,
			versions: [
				{ version: '1.1.0', reviewed: false },
				{ version: '1.0.0', reviewed: true },
			],
		})
	})

	it('holds one that wants more, or comes from someone else', async () => {
		const { ids, desk, decide, listFirst } = await setUp()
		await listFirst({ capabilities: { network: ['a.example'] } })
		publish('1.1.0', {
			at: '2026-12-21T00:00:00.000Z',
			repositoryId: '555',
			publisher: 'mallory',
			capabilities: { network: ['a.example', 'b.example'], secrets: true, pages: ['/x'] },
			files: [{ path: 'package/migrations/0001_x.sql', content: 'DROP TABLE notes;' }],
		})
		await market.poll()
		expect(await ids()).toEqual(['hello@1.0.0'])
		const [held] = (await desk()).held
		expect(held).toMatchObject({ version: '1.1.0', previous: '1.0.0' })
		expect(held?.findings.map(({ code, detail }) => [code, detail])).toEqual([
			['repository-changed', 'https://github.com/acme/hello'],
			['publisher-changed', 'mallory'],
			['new-network', 'b.example'],
			['new-capability', 'secrets'],
			['new-capability', 'pages: /x'],
			['destructive-sql', undefined],
		])
		expect(await decide('1.1.0', false)).toMatchObject({ status: 200 })
		expect(await ids()).toEqual(['hello@1.0.0'])
		await market.poll()
		expect((await desk()).held).toEqual([])
	})

	it('never lists one without provenance or with another plugin ID', async () => {
		const { ids, desk, decide, listFirst } = await setUp()
		await listFirst()
		publish('1.1.0', { at: '2026-12-21T00:00:00.000Z', repositoryId: null })
		publish('1.2.0', { at: '2026-12-21T01:00:00.000Z', pluginId: 'other' })
		await market.poll()
		expect(await ids()).toEqual(['hello@1.0.0'])
		expect((await desk()).held).toEqual([])
		expect(await decide('1.1.0', true)).toMatchObject({ status: 409 })
		expect(await decide('1.2.0', true)).toMatchObject({ status: 409 })
	})

	it('waits for OSV instead of listing unchecked, and tries again', async () => {
		const { ids, desk, listFirst } = await setUp()
		await listFirst()
		publish('1.1.0', { at: '2026-12-21T00:00:00.000Z' })
		osvDown = true
		await market.poll()
		expect(await ids()).toEqual(['hello@1.0.0'])
		expect((await desk()).failing).toMatchObject([{ package: NAME, error: 'OSV answered 503' }])
		osvDown = false
		await market.poll()
		expect(await ids()).toEqual(['hello@1.1.0'])
		expect((await desk()).failing).toEqual([])
	})

	it('holds one OSV has an advisory about', async () => {
		const { ids, desk, listFirst } = await setUp()
		await listFirst()
		publish('1.1.0', { at: '2026-12-21T00:00:00.000Z' })
		vulns.set(`${NAME}@1.1.0`, ['GHSA-1'])
		await market.poll()
		expect(await ids()).toEqual(['hello@1.0.0'])
		expect(await desk()).toMatchObject({
			held: [{ version: '1.1.0', findings: [{ code: 'vulnerability', detail: 'GHSA-1' }] }],
			advisories: [],
		})
	})

	it('brings back what npm lost for a while, as it stood', async () => {
		const { ids, desk, listFirst } = await setUp()
		await listFirst()
		publish('1.1.0', { at: '2026-12-21T00:00:00.000Z' })
		publish('1.2.0', { at: '2026-12-21T01:00:00.000Z', capabilities: { secrets: true } })
		await market.poll()
		expect(await ids()).toEqual(['hello@1.1.0'])
		const { registryUrl } = remotes
		const empty = await startFakeNpmRegistry()
		cleanups.push(() => empty.close())
		Reflect.set(remotes, 'registryUrl', empty.url)
		await market.poll()
		expect(await ids()).toEqual([])
		expect((await desk()).held).toEqual([])
		Reflect.set(remotes, 'registryUrl', registryUrl)
		await market.poll()
		expect(await ids()).toEqual(['hello@1.1.0'])
		expect((await desk()).held).toMatchObject([{ version: '1.2.0', previous: '1.1.0' }])
	})

	it('ignores versions older than the listing', async () => {
		const { read, listFirst } = await setUp()
		publish('0.9.0', { at: '2026-12-01T00:00:00.000Z' })
		await listFirst()
		await market.poll()
		expect((await read<PluginDetail>('plugin?id=hello')).versions).toHaveLength(1)
	})
})

describe('the safety list', () => {
	it('vouches for reviewed tarballs and carries recalls until they are withdrawn', async () => {
		const { call, desk, ids, listFirst, forumList, admin, alice } = await setUp()
		const integrity = await listFirst()
		const before = await forumList()
		expect(before.isReviewed(NAME, '1.0.0', integrity)).toBe(true)
		expect(before.isReviewed(NAME, '1.0.0', 'sha512-other')).toBe(false)

		const recall = {
			package: NAME,
			versions: '<2.0.0',
			level: 'malicious',
			reason: { en: 'Steals tokens' },
		}
		expect(await call('recall', recall, alice)).toMatchObject({ status: 403 })
		expect(await call('recall', { ...recall, versions: 'many' }, admin)).toMatchObject({
			status: 422,
			body: { error: { key: 'market.range_invalid' } },
		})
		expect(await call('recall', recall, admin)).toMatchObject({ status: 200 })
		const after = await forumList()
		expect(after.advisoriesFor(NAME, '1.0.0')).toMatchObject([
			{ id: 'PXA-1', level: 'malicious', reason: { en: 'Steals tokens' } },
		])
		expect(after.advisoriesFor(NAME, '2.0.0')).toEqual([])
		expect(after.status().sequence).toBeGreaterThan(before.status().sequence ?? 0)
		expect(await ids()).toEqual([])

		const [{ id } = { id: '' }] = (await desk()).advisories
		expect(await call('withdraw-recall', { id }, admin)).toMatchObject({ status: 200 })
		expect((await forumList()).advisoriesFor(NAME, '1.0.0')).toEqual([])
		expect(await ids()).toEqual(['hello@1.0.0'])

		const older = { ...recall, versions: '<1.0.0', level: 'vulnerable' }
		expect(await call('recall', older, admin)).toMatchObject({ status: 200 })
		expect(await call('plugin?id=hello')).toMatchObject({
			body: { advisory: null, advisories: [{ versions: '<1.0.0', affectsCurrent: false }] },
		})
	})

	it('does not vouch for a version that was listed without a review', async () => {
		const { ids, listFirst, forumList } = await setUp()
		const reviewed = await listFirst()
		const listed = publish('1.1.0', { at: '2026-12-21T00:00:00.000Z' })
		await market.poll()
		expect(await ids()).toEqual(['hello@1.1.0'])
		const list = await forumList()
		expect(list.isReviewed(NAME, '1.0.0', reviewed)).toBe(true)
		expect(list.isReviewed(NAME, '1.1.0', listed)).toBe(false)
	})

	it('is signed again once a day, and otherwise answers 304', async () => {
		const { harness, desk } = await setUp()
		const sequence = async () => (await desk()).safetyList?.sequence
		const first = await sequence()
		const etag = (await harness.request(LIST_PATH)).headers.get('etag')
		const again = () => harness.request(LIST_PATH, { headers: { 'if-none-match': `W/${etag}` } })
		clock += HOUR
		await market.poll()
		expect(await sequence()).toBe(first)
		expect((await again()).status).toBe(304)
		clock += 24 * HOUR
		await market.poll()
		expect(await sequence()).toBeGreaterThan(first ?? 0)
		expect((await again()).status).toBe(200)
	})

	it('blocks what OSV calls malware until a person decides', async () => {
		const { call, decide, desk, ids, listFirst, forumList, admin } = await setUp()
		await listFirst()
		vulns.set(`${NAME}@1.0.0`, ['MAL-2026-1'])
		await market.poll()
		expect(await ids()).toEqual(['hello@1.0.0'])
		clock += 25 * HOUR
		await market.poll()
		expect(await ids()).toEqual([])
		expect((await desk()).held).toMatchObject([
			{ version: '1.0.0', findings: [{ code: 'vulnerability', detail: 'MAL-2026-1' }] },
		])
		expect((await forumList()).advisoriesFor(NAME, '1.0.0')).toMatchObject([{ level: 'blocked' }])

		// A false alarm: withdrawn and approved, it does not come back.
		const [{ id } = { id: '' }] = (await desk()).advisories
		await call('withdraw-recall', { id }, admin)
		await decide('1.0.0', true)
		clock += 25 * HOUR
		await market.poll()
		expect(await ids()).toEqual(['hello@1.0.0'])
		expect((await forumList()).advisoriesFor(NAME, '1.0.0')).toEqual([])
	})
})

describe('reports and the review desk', () => {
	it('takes reports from members and shows them to reviewers only', async () => {
		const { call, read, desk, listFirst, alice, admin } = await setUp()
		await listFirst()
		const report = { id: 'hello', reason: 'It mines coins' }
		expect(await call('report', report)).toMatchObject({ status: 401 })
		expect(await call('report', report, alice)).toMatchObject({ status: 200 })
		expect(await call('desk', undefined, alice)).toMatchObject({ status: 403 })
		expect(
			await call('decide', { package: NAME, version: '1.0.0', approve: false }, alice),
		).toMatchObject({ status: 403 })
		expect((await read<Catalog>('search', admin)).waiting).toBe(1)
		expect(await read<Catalog>('search', alice)).not.toHaveProperty('waiting')
		expect(await read<Catalog>('search')).not.toHaveProperty('waiting')
		const [open] = (await desk()).reports
		expect(open).toMatchObject({
			listed: { id: 'hello', version: '1.0.0' },
			reason: 'It mines coins',
		})
		expect(await call('report', report, alice)).toMatchObject({
			status: 409,
			body: { error: { key: 'report.duplicate' } },
		})
		expect(await call('resolve-report', { id: open?.id }, admin)).toMatchObject({ status: 200 })
		expect((await desk()).reports).toEqual([])
		expect(await call('resolve-report', { id: open?.id }, admin)).toMatchObject({
			status: 409,
			body: { error: { key: 'market.outdated' } },
		})
		expect(await call('report', report, alice)).toMatchObject({ status: 200 })
	})

	it('turns a decision around, and tells the author why a version was turned down', async () => {
		const { call, desk, decide, ids, listFirst, register, forumList, admin } = await setUp()
		const integrity = await listFirst()
		const reject = { package: NAME, version: '1.0.0', approve: false, note: 'It phones home' }
		expect(await call('decide', reject, admin)).toMatchObject({ status: 200 })
		expect(await ids()).toEqual([])
		expect(await call('decide', reject, admin)).toMatchObject({ status: 409 })
		expect((await forumList()).isReviewed(NAME, '1.0.0', integrity)).toBe(false)
		expect((await desk()).decided).toMatchObject([
			{ id: 'hello', version: '1.0.0', status: 'rejected', note: 'It phones home' },
		])
		expect(await register()).toMatchObject({
			status: 200,
			body: { status: 'rejected', note: 'It phones home' },
		})
		expect(await decide('1.0.0', true)).toMatchObject({ status: 200 })
		expect(await ids()).toEqual(['hello@1.0.0'])
		expect((await desk()).decided).toMatchObject([{ status: 'listed', note: null }])
	})

	it('holds updates adding browser code, protects repo ownership on old approvals, and supports lookup/recall editing', async () => {
		const { call, read, decide, desk, listFirst, forumList, admin } = await setUp()
		await listFirst()

		// Auto-listed 1.1.0 with no browser code
		publish('1.1.0', { at: '2026-12-21T00:00:00.000Z' })
		// 1.2.0 adds browser code -> must be held with `new-browser-code`
		publish('1.2.0', {
			at: '2026-12-21T01:00:00.000Z',
			files: [{ path: 'package/dist/web/client.mjs', content: 'export default {}' }],
		})
		await market.poll()
		expect((await desk()).held).toMatchObject([
			{ version: '1.2.0', findings: [{ code: 'new-browser-code' }] },
		])

		// Lookup finds auto-listed 1.1.0 even though it is not in recent `decided`
		const lookup = await read<LookupPackage>(`package-versions?package=${NAME}`, admin)
		expect(lookup.versions.map((v) => `${v.version}:${v.status}`)).toEqual([
			'1.2.0:held',
			'1.1.0:listed',
			'1.0.0:listed',
		])

		// Approving an older version from a different repository does not overwrite ownership
		publish('0.9.5', { at: '2026-12-21T02:00:00.000Z', repositoryId: '999' })
		await market.poll()
		expect(await decide('0.9.5', true)).toMatchObject({ status: 200 })
		// Original repo (100) still owns the package and can withdraw it
		expect(await call('withdraw', { package: NAME, token: await token('999') })).toMatchObject({
			status: 404,
		})

		// Recall validates package exists & supports preview + editing reason/fixedIn
		const missing = await call(
			'recall',
			{
				package: 'pluxum-plugin-ghost',
				versions: '<2.0.0',
				level: 'vulnerable',
				reason: { en: 'x' },
			},
			admin,
		)
		expect(missing).toMatchObject({ status: 404 })
		const previewMissing = await read<RecallPreview>(
			'preview-recall?package=pluxum-plugin-ghost&versions=%3C2.0.0',
			admin,
		)
		expect(previewMissing).toMatchObject({ exists: false, matchingVersions: [] })
		const previewHit = await read<RecallPreview>(
			`preview-recall?package=${NAME}&versions=%3C1.2.0`,
			admin,
		)
		expect(previewHit.exists).toBe(true)
		expect(previewHit.matchingVersions).toContain('1.1.0')
		expect(previewHit.matchingVersions).not.toContain('1.2.0')

		expect(
			await call(
				'recall',
				{
					package: NAME,
					versions: '<1.2.0',
					level: 'vulnerable',
					reason: { en: 'Initial reason' },
				},
				admin,
			),
		).toMatchObject({ status: 200 })
		const [{ id } = { id: '' }] = (await desk()).advisories
		expect(
			await call(
				'update-recall',
				{ id, reason: { 'zh-CN': '已更新原因', en: 'Updated reason' }, fixedIn: '1.2.0' },
				admin,
			),
		).toMatchObject({ status: 200 })
		expect((await forumList()).advisoriesFor(NAME, '1.1.0')).toMatchObject([
			{ id, reason: { 'zh-CN': '已更新原因', en: 'Updated reason' }, fixedIn: '1.2.0' },
		])
		expect(await call('update-recall', { id, fixedIn: null }, admin)).toMatchObject({ status: 200 })
		expect((await forumList()).advisoriesFor(NAME, '1.1.0')[0]).not.toHaveProperty('fixedIn')
		expect(await call('withdraw', { package: NAME, token: await token('100') })).toMatchObject({
			status: 200,
		})
	})

	it('tells anyone where a package stands, with the reason only for a rejected version', async () => {
		const { call, read, listFirst, admin } = await setUp()
		await listFirst()
		publish('1.1.0', { at: '2026-12-21T00:00:00.000Z', capabilities: { secrets: true } })
		await market.poll()
		const reject = { package: NAME, version: '1.1.0', approve: false, note: 'Why secrets?' }
		expect(await call('decide', reject, admin)).toMatchObject({ status: 200 })

		expect(await read<PackageStatus>(`package-status?package=${NAME}`)).toEqual({
			package: NAME,
			id: 'hello',
			status: 'active',
			versions: [
				{
					version: '1.1.0',
					status: 'rejected',
					reviewed: false,
					note: 'Why secrets?',
					publishedAt: '2026-12-21T00:00:00.000Z',
				},
				{
					version: '1.0.0',
					status: 'listed',
					reviewed: true,
					note: null,
					publishedAt: '2026-12-20T00:00:00.000Z',
				},
			],
		})

		// A note kept with a version that was approved is not given out.
		expect(
			await call(
				'decide',
				{ package: NAME, version: '1.1.0', approve: true, note: 'For reviewers' },
				admin,
			),
		).toMatchObject({ status: 200 })
		const approved = await read<PackageStatus>(`package-status?package=${NAME}`)
		expect(approved.versions.map((version) => version.note)).toEqual([null, null])

		expect(await call('package-status?package=pluxum-plugin-ghost')).toMatchObject({
			status: 404,
			body: { error: { key: 'entity.not_found', params: { entity: 'plugin' } } },
		})
	})

	it('finds packages by part of their name or plugin ID, exact matches first', async () => {
		const { call, read, register, admin, alice } = await setUp()
		publish('1.0.0', { pluginId: 'greeter' }, 'pluxum-plugin-aaa-greeter-extra')
		publish('1.0.0', { pluginId: 'hello' })
		publish('1.0.0', { pluginId: 'hello-world' }, 'pluxum-plugin-aaa')
		for (const name of ['pluxum-plugin-aaa-greeter-extra', NAME, 'pluxum-plugin-aaa']) {
			// oxlint-disable-next-line no-await-in-loop -- one after another
			expect(await register(name)).toMatchObject({ status: 200 })
		}
		const search = async (q: string) =>
			(await read<LookupPackage[]>(`search-packages?q=${encodeURIComponent(q)}`, admin)).map(
				(found) => found.package,
			)

		// Exact plugin ID before a partial match that sorts earlier by name.
		expect(await search('HELLO')).toEqual([NAME, 'pluxum-plugin-aaa'])
		expect(await search(' Plugin-AAA ')).toEqual([
			'pluxum-plugin-aaa',
			'pluxum-plugin-aaa-greeter-extra',
		])
		expect(await search(NAME.toUpperCase())).toEqual([NAME])
		// Not wildcards.
		expect(await search('%')).toEqual([])
		expect(await search('_')).toEqual([])
		expect(await read<LookupPackage[]>('search-packages?q=world', admin)).toMatchObject([
			{
				package: 'pluxum-plugin-aaa',
				id: 'hello-world',
				status: 'active',
				versions: [{ version: '1.0.0', status: 'held' }],
			},
		])

		expect(await call('search-packages?q=hello')).toMatchObject({ status: 401 })
		expect(await call('search-packages?q=hello', undefined, alice)).toMatchObject({
			status: 403,
		})
	})

	it('edits and clears what a recall points at, and says when a fixed version is not one', async () => {
		const { call, desk, listFirst, forumList, admin } = await setUp()
		await listFirst()
		const recall = {
			package: NAME,
			versions: '*',
			level: 'vulnerable',
			reason: { en: 'Leaks' },
		}
		const invalid = { status: 422, body: { error: { key: 'market.version_invalid' } } }
		expect(await call('recall', { ...recall, fixedIn: 'soon' }, admin)).toMatchObject(invalid)
		expect(await call('recall', recall, admin)).toMatchObject({ status: 200 })
		const [{ id } = { id: '' }] = (await desk()).advisories
		expect(await call('update-recall', { id, fixedIn: 'v1.2' }, admin)).toMatchObject(invalid)

		const pointers = {
			replacement: 'pluxum-plugin-safe',
			url: 'https://example.com/advisory',
		}
		expect(await call('update-recall', { id, ...pointers }, admin)).toMatchObject({ status: 200 })
		expect((await forumList()).advisoriesFor(NAME, '1.0.0')).toMatchObject([pointers])
		// Left out of an edit, they stay.
		expect(await call('update-recall', { id, fixedIn: '1.0.1' }, admin)).toMatchObject({
			status: 200,
		})
		expect((await desk()).advisories).toMatchObject([pointers])
		expect(
			await call('update-recall', { id, url: 'http://example.com/advisory' }, admin),
		).toMatchObject({ status: 422 })
		expect(await call('update-recall', { id, replacement: null, url: null }, admin)).toMatchObject({
			status: 200,
		})
		const [cleared] = (await desk()).advisories
		expect(cleared).not.toHaveProperty('replacement')
		expect(cleared).not.toHaveProperty('url')
	})

	it('backs off a failing OSV recheck so subsequent versions are still checked', async () => {
		const { desk, listFirst } = await setUp()
		await listFirst()
		// 1.0.0 of NAME fails OSV; 1.1.0 succeeds and gets held for GHSA-2
		publish('1.1.0', { at: '2026-12-21T00:00:00.000Z' })
		await market.poll()
		osvFail.add(`${NAME}@1.0.0`)
		vulns.set(`${NAME}@1.1.0`, ['GHSA-2'])
		clock += 25 * HOUR
		await market.poll()
		expect((await desk()).held).toMatchObject([
			{ package: NAME, version: '1.1.0', findings: [{ code: 'vulnerability', detail: 'GHSA-2' }] },
		])
	})
})
