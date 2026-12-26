import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import type { PGlite } from '@electric-sql/pglite'
import { definePlugin, type HttpIngress, type PluxumPluginClass } from '@pluxum/sdk'
import type { Hono } from 'hono'
import { Pool } from 'pg'
import pino from 'pino'
import {
	createPgRuntimeDatabase,
	createPgliteRuntimeDatabase,
	type RuntimeDatabase,
} from '../db/driver.ts'
import { createIngressPlugin, createPluxumHttpApp } from '../http/index.ts'
import { RuntimeJobsManager } from '../infra/jobs.ts'
import type { RedisManagerLike } from '../infra/redis.ts'
import { RuntimeStorageManager } from '../infra/storage.ts'
import { PluxumRuntime, type RegisterPluginOptions } from '../lifecycle/container.ts'
import { createKeyring, generateSecretKeyPair, type SecretKeyring } from '../secrets/jwe.ts'

export interface CreateTestRuntimeOptions {
	readonly pglite?: PGlite
	readonly db?: RuntimeDatabase
	readonly keyring?: SecretKeyring
	readonly redis?: RedisManagerLike
	readonly storage?: RuntimeStorageManager
	readonly registerIngress?: boolean
}

export interface TestRuntimeHarness extends AsyncDisposable {
	readonly runtime: PluxumRuntime
	readonly db: RuntimeDatabase
	readonly app: Hono
	readonly ingress: HttpIngress
	readonly keyring: SecretKeyring
	readonly storageDir: string
	register(ctor: PluxumPluginClass, options?: RegisterPluginOptions): void
	request(input: string | Request, init?: RequestInit): Promise<Response>
	close(): Promise<void>
}

let defaultKeyringPromise: Promise<SecretKeyring> | undefined
function getDefaultTestKeyring(): Promise<SecretKeyring> {
	defaultKeyringPromise ??= generateSecretKeyPair('test-k1').then((pair) =>
		createKeyring([pair], 'test-k1'),
	)
	return defaultKeyringPromise
}

let pgliteSnapshotPromise: Promise<Uint8Array<ArrayBuffer>> | undefined

async function loadPgliteSnapshot(): Promise<Uint8Array<ArrayBuffer>> {
	const { PGlite } = await import('@electric-sql/pglite')
	const build = await stat(createRequire(import.meta.url).resolve('@electric-sql/pglite'))
	const snapshot = resolve(tmpdir(), `pluxum-pglite-${build.size}-${Math.trunc(build.mtimeMs)}.tar`)
	const saved = await readFile(snapshot).catch(() => undefined)
	if (saved !== undefined) return new Uint8Array(saved)

	const db = new PGlite()
	await db.waitReady
	const dump = await db.dumpDataDir('none')
	await db.close()
	const bytes = new Uint8Array(await dump.arrayBuffer())
	const partial = `${snapshot}.${randomUUID()}`
	await writeFile(partial, bytes)
	await rename(partial, snapshot)
	return bytes
}

/**
 * `initdb` costs over a second of CPU and every test database would repeat it. The first one dumps
 * its empty cluster to a file named after the installed PGlite build; each worker caches the bytes
 * in memory so subsequent databases avoid both `initdb` and repeated 40 MB disk reads.
 */
async function bootTestPGlite(): Promise<PGlite> {
	const { PGlite } = await import('@electric-sql/pglite')
	pgliteSnapshotPromise ??= loadPgliteSnapshot()
	const bytes = await pgliteSnapshotPromise
	return new PGlite({ loadDataDir: new Blob([bytes]) })
}

let pgAdminPool: Pool | undefined
let pgAdminUrl: string | undefined

async function bootTestPostgres(adminUrl: string): Promise<RuntimeDatabase> {
	if (!pgAdminPool || pgAdminUrl !== adminUrl) {
		pgAdminPool = new Pool({ connectionString: adminUrl, max: 2, allowExitOnIdle: true })
		pgAdminUrl = adminUrl
	}
	const admin = pgAdminPool
	const dbName = `pluxum_t_${randomUUID().replaceAll('-', '')}`
	await admin.query(`CREATE DATABASE "${dbName}"`)

	const url = new URL(adminUrl)
	url.pathname = `/${dbName}`
	const pool = new Pool({ connectionString: url.toString(), max: 4, allowExitOnIdle: true })
	const base = createPgRuntimeDatabase(pool, { ownsPool: true })
	return {
		...base,
		async close() {
			await base.close()
			await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`).catch(() => {})
		},
	}
}

/** Creates an isolated test runtime backed by `FORUM_TEST_DATABASE_URL` (CI) or PGlite, local temp storage, and Hono. */
export async function createTestRuntime(
	options: CreateTestRuntimeOptions = {},
): Promise<TestRuntimeHarness> {
	const pgUrl = process.env.FORUM_TEST_DATABASE_URL?.trim()
	const db =
		options.db ??
		(options.pglite === undefined && pgUrl
			? await bootTestPostgres(pgUrl)
			: await createPgliteRuntimeDatabase(options.pglite ?? (await bootTestPGlite()), {
					ownsClient: options.pglite === undefined,
				}))
	const ownsDb = options.db === undefined
	const keyring = options.keyring ?? (await getDefaultTestKeyring())
	const storageDir = await mkdtemp(resolve(tmpdir(), 'pluxum-test-storage-'))
	const storage =
		options.storage ?? new RuntimeStorageManager({ type: 'local', rootDir: storageDir })
	const logger = pino({ level: 'silent' })

	const runtime = new PluxumRuntime({
		logger,
		db,
		keyring,
		redis: options.redis,
		storage,
		jobs: new RuntimeJobsManager({ db, enablePgBoss: false }),
	})

	const { app, ingress } = createPluxumHttpApp({ runtime })
	if (options.registerIngress !== false) {
		runtime.registerBuiltIn(createIngressPlugin(ingress))
	}

	let closed = false
	const close = async (): Promise<void> => {
		if (closed) return
		closed = true
		await runtime.close()
		if (ownsDb) {
			await db.close()
		}
		await rm(storageDir, { recursive: true, force: true }).catch(() => {})
	}

	return {
		runtime,
		db,
		app,
		ingress,
		keyring,
		storageDir,
		register(ctor, opts) {
			runtime.registerBuiltIn(ctor, opts)
		},
		request(input, init) {
			if (input instanceof Request) {
				return Promise.resolve(app.request(input))
			}
			const url =
				input.startsWith('http://') || input.startsWith('https://')
					? input
					: `http://pluxum.test${input.startsWith('/') ? input : `/${input}`}`
			return Promise.resolve(app.request(url, init))
		},
		close,
		async [Symbol.asyncDispose]() {
			await close()
		},
	}
}

export interface FakeAuthOptions {
	readonly header?: string
	readonly allowsOrigin?: (request: Request) => boolean
	readonly publicOrigin?: string | null | (() => string | null)
}

/**
 * Stand-in `auth` service plugin for tests: authenticates requests by the `x-test-user` header
 * and supports `allowsOrigin`, `publicOrigin`, and `registerMailer` / `mailer`.
 */
export function createFakeAuthPlugin(options: FakeAuthOptions = {}): PluxumPluginClass {
	const header = options.header ?? 'x-test-user'
	const allowsOrigin =
		options.allowsOrigin ?? ((request: Request) => !request.headers.has('origin'))
	const publicOrigin =
		typeof options.publicOrigin === 'function'
			? options.publicOrigin
			: () => options.publicOrigin ?? null

	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `@pluxum/runtime` stays decoupled from `@pluxum/core` (auth) so `Services['auth']` may not be in scope for every consumer
	class FakeAuth extends definePlugin({ id: 'auth', provides: 'auth' as never }) {
		override setup(): never {
			const mailers: unknown[] = []
			const fake = {
				authenticate: (request: Request) => {
					const userId = request.headers.get(header)
					return Promise.resolve(
						userId === null
							? { status: 'guest' as const }
							: { status: 'authenticated' as const, userId },
					)
				},
				allowsOrigin,
				publicOrigin,
				registerMailer: (mailer: unknown) => {
					mailers.push(mailer)
					return () => {
						const idx = mailers.indexOf(mailer)
						if (idx >= 0) mailers.splice(idx, 1)
					}
				},
				mailer: () => mailers.at(-1),
			}
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test stub only implements the subset of ForumAuth exercised by route tests
			return fake as never
		}
	}
	return FakeAuth
}

export interface ForumTestResponse {
	readonly status: number
	// oxlint-disable-next-line typescript/no-explicit-any -- parsed JSON in tests stays untyped so each test asserts its expected shape
	readonly body: any
}

export interface ForumTestClient {
	get(path: string, headers?: Readonly<Record<string, string>>): Promise<ForumTestResponse>
	post(
		path: string,
		payload?: unknown,
		headers?: Readonly<Record<string, string>>,
	): Promise<ForumTestResponse>
	patch(
		path: string,
		payload?: unknown,
		headers?: Readonly<Record<string, string>>,
	): Promise<ForumTestResponse>
	delete(path: string, headers?: Readonly<Record<string, string>>): Promise<ForumTestResponse>
}

/** Lightweight JSON client targeting `/api/forum` for plugin tests. */
export function createForumTestClient(
	harness: TestRuntimeHarness,
	userId?: string,
): ForumTestClient {
	const identity: Record<string, string> = userId === undefined ? {} : { 'x-test-user': userId }
	const send = async (
		method: string,
		path: string,
		payload?: unknown,
		headers?: Readonly<Record<string, string>>,
	): Promise<ForumTestResponse> => {
		const response = await harness.request(`/api/forum${path}`, {
			method,
			headers: {
				...identity,
				...(payload === undefined ? {} : { 'content-type': 'application/json' }),
				...headers,
			},
			body: payload === undefined ? undefined : JSON.stringify(payload),
		})
		const text = await response.text()
		return { status: response.status, body: text ? JSON.parse(text) : undefined }
	}
	return {
		get: (path, headers) => send('GET', path, undefined, headers),
		post: (path, payload, headers) => send('POST', path, payload, headers),
		patch: (path, payload, headers) => send('PATCH', path, payload, headers),
		delete: (path, headers) => send('DELETE', path, undefined, headers),
	}
}
