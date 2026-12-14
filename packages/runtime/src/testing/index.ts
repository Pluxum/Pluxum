import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import type { PGlite } from '@electric-sql/pglite'
import type { HttpIngress, PluxumPluginClass } from '@pluxum/sdk'
import type { Hono } from 'hono'
import pino from 'pino'
import { createPgliteRuntimeDatabase, type RuntimeDatabase } from '../db/driver.ts'
import { createIngressPlugin, createPluxumHttpApp } from '../http/index.ts'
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

/** Creates an isolated in-memory test runtime backed by PGlite, local temp storage, and Hono. */
export async function createTestRuntime(
	options: CreateTestRuntimeOptions = {},
): Promise<TestRuntimeHarness> {
	const db = options.db ?? (await createPgliteRuntimeDatabase(options.pglite))
	const ownsDb = options.db === undefined
	const keyring =
		options.keyring ?? createKeyring([await generateSecretKeyPair('test-k1')], 'test-k1')
	const storageDir = await mkdtemp(resolve(tmpdir(), 'pluxum-test-storage-'))
	const storage =
		options.storage ?? new RuntimeStorageManager({ type: 'local', rootDir: storageDir })

	const runtime = new PluxumRuntime({
		logger: pino({ level: 'silent' }),
		db,
		keyring,
		redis: options.redis,
		storage,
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
