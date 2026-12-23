import { randomUUID } from 'node:crypto'
import { chmod, link, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { decodeProtectedHeader } from 'jose'
import { ensureRuntimeSystemSchema, runTx, type RuntimeDatabase } from '../db/driver.ts'
import { isEnoent, runSequential } from '../internal.ts'
import {
	createKeyring,
	decryptSecret,
	encryptSecret,
	generateSecretKeyPair,
	reencryptSecret,
	SECRET_JWE_ALG,
	SECRET_JWE_ENC,
	type SecretKeyPair,
	type SecretKeyring,
} from './jwe.ts'

export interface SecretStore {
	get(pluginId: string, key: string): Promise<string | null>
	set(pluginId: string, key: string, plaintext: string): Promise<void>
	setEncrypted?(pluginId: string, key: string, jwe: string, kid: string): Promise<void>
	delete(pluginId: string, key: string): Promise<void>
	listKeys?(pluginId: string): Promise<string[]>
	clearPluginCache(pluginId: string): void
}

interface SecretBackend {
	read(pluginId: string, key: string): Promise<string | null>
	write(pluginId: string, key: string, payload: string, kid: string): Promise<void>
	remove(pluginId: string, key: string): Promise<void>
	listKeys(pluginId: string): Promise<string[]>
}

function cacheKey(pluginId: string, key: string): string {
	return `${pluginId}\0${key}`
}

class CachedSecretStore implements SecretStore {
	protected readonly plaintextCache = new Map<string, string>()
	private readonly backend: SecretBackend
	protected readonly keyring?: SecretKeyring

	constructor(backend: SecretBackend, keyring?: SecretKeyring) {
		this.backend = backend
		this.keyring = keyring
	}

	async get(pluginId: string, key: string): Promise<string | null> {
		const ck = cacheKey(pluginId, key)
		const cached = this.plaintextCache.get(ck)
		if (cached !== undefined) return cached
		const stored = await this.backend.read(pluginId, key)
		if (stored === null) return null
		const plaintext = this.keyring
			? await decryptSecret(this.keyring, { pluginId, secretKey: key }, stored)
			: stored
		this.plaintextCache.set(ck, plaintext)
		return plaintext
	}

	async set(pluginId: string, key: string, plaintext: string): Promise<void> {
		if (!this.keyring) {
			await this.backend.write(pluginId, key, plaintext, 'plain')
		} else {
			const current = this.keyring.keys[this.keyring.currentKid]
			if (!current) throw new Error(`Unknown keyring kid "${this.keyring.currentKid}"`)
			const jwe = await encryptSecret(
				current.publicJwk,
				current.kid,
				{ pluginId, secretKey: key },
				plaintext,
			)
			await this.backend.write(pluginId, key, jwe, current.kid)
		}
		this.plaintextCache.set(cacheKey(pluginId, key), plaintext)
	}

	/**
	 * Stores an already-encrypted JWE after verifying it would decrypt for exactly this
	 * `pluginId`/`key` under `kid` of this store's keyring (algorithms, header binding, and the
	 * AES-GCM tag), so tampered or mis-scoped ciphertexts are rejected up front.
	 */
	async setEncrypted(pluginId: string, key: string, jwe: string, kid: string): Promise<void> {
		if (!this.keyring) {
			throw new Error('setEncrypted requires a secret keyring')
		}
		if (!Object.hasOwn(this.keyring.keys, kid)) {
			throw new Error(`Secret JWE references unknown keyring kid "${kid}"`)
		}
		let header: ReturnType<typeof decodeProtectedHeader>
		try {
			header = decodeProtectedHeader(jwe)
		} catch {
			throw new Error('Secret JWE has a malformed protected header')
		}
		if (header.alg !== SECRET_JWE_ALG || header.enc !== SECRET_JWE_ENC) {
			throw new Error('Secret JWE uses unexpected algorithms')
		}
		if (header.kid !== kid) {
			throw new Error('Secret JWE protected header "kid" does not match the supplied kid')
		}
		if (Reflect.get(header, 'pluginId') !== pluginId || Reflect.get(header, 'secretKey') !== key) {
			throw new Error(`Secret JWE scope mismatch: expected ${pluginId}/${key}`)
		}
		// Full decryption authenticates the ciphertext; the plaintext is discarded.
		await decryptSecret(this.keyring, { pluginId, secretKey: key }, jwe)
		await this.backend.write(pluginId, key, jwe, kid)
		this.plaintextCache.delete(cacheKey(pluginId, key))
	}

	async delete(pluginId: string, key: string): Promise<void> {
		await this.backend.remove(pluginId, key)
		this.plaintextCache.delete(cacheKey(pluginId, key))
	}

	async listKeys(pluginId: string): Promise<string[]> {
		const keys = await this.backend.listKeys(pluginId)
		return [...keys].toSorted()
	}

	clearPluginCache(pluginId: string): void {
		const prefix = `${pluginId}\0`
		for (const entryKey of this.plaintextCache.keys()) {
			if (entryKey.startsWith(prefix)) this.plaintextCache.delete(entryKey)
		}
	}
}

export class MemorySecretStore extends CachedSecretStore {
	constructor(keyring?: SecretKeyring) {
		const map = new Map<string, string>()
		super(
			{
				read: async (pluginId, key) => map.get(cacheKey(pluginId, key)) ?? null,
				write: async (pluginId, key, payload) => {
					map.set(cacheKey(pluginId, key), payload)
				},
				remove: async (pluginId, key) => {
					map.delete(cacheKey(pluginId, key))
				},
				listKeys: async (pluginId) => {
					const prefix = `${pluginId}\0`
					const keys: string[] = []
					for (const entryKey of map.keys()) {
						if (entryKey.startsWith(prefix)) keys.push(entryKey.slice(prefix.length))
					}
					return keys.toSorted()
				},
			},
			keyring,
		)
	}
}

export class PgSecretStore extends CachedSecretStore {
	private readonly db: RuntimeDatabase

	constructor(db: RuntimeDatabase, keyring: SecretKeyring) {
		super(
			{
				async read(pluginId, key) {
					await ensureRuntimeSystemSchema(db)
					const res = await db.execute(
						`SELECT "jwe" FROM "pluxum"."secrets" WHERE "plugin_id" = $1 AND "secret_key" = $2`,
						[pluginId, key],
					)
					return typeof res.rows[0]?.jwe === 'string' ? res.rows[0].jwe : null
				},
				async write(pluginId, key, jwe, kid) {
					await ensureRuntimeSystemSchema(db)
					await db.execute(
						`INSERT INTO "pluxum"."secrets" ("plugin_id", "secret_key", "jwe", "kid", "updated_at")
						 VALUES ($1, $2, $3, $4, now())
						 ON CONFLICT ("plugin_id", "secret_key") DO UPDATE
						 SET "jwe" = EXCLUDED."jwe", "kid" = EXCLUDED."kid", "updated_at" = now()`,
						[pluginId, key, jwe, kid],
					)
				},
				async remove(pluginId, key) {
					await ensureRuntimeSystemSchema(db)
					await db.execute(
						`DELETE FROM "pluxum"."secrets" WHERE "plugin_id" = $1 AND "secret_key" = $2`,
						[pluginId, key],
					)
				},
				async listKeys(pluginId) {
					await ensureRuntimeSystemSchema(db)
					const res = await db.execute(
						`SELECT "secret_key" FROM "pluxum"."secrets" WHERE "plugin_id" = $1 ORDER BY "secret_key" ASC`,
						[pluginId],
					)
					return res.rows
						.flatMap((row) => (typeof row.secret_key === 'string' ? [row.secret_key] : []))
						.toSorted()
				},
			},
			keyring,
		)
		this.db = db
	}

	/**
	 * Re-encrypts every secret not already under `nextKeyring.currentKid` (judged by both the
	 * `kid` column and the JWE protected header) inside one transaction, serialized across
	 * processes by an advisory lock.
	 */
	async rotateAll(nextKeyring: SecretKeyring): Promise<number> {
		await ensureRuntimeSystemSchema(this.db)
		const rotated = await this.db.withAdvisoryLock('pluxum:secrets:rotate', (session) =>
			runTx(session, async (tx) => {
				const res = await tx.execute(
					`SELECT "plugin_id", "secret_key", "jwe", "kid" FROM "pluxum"."secrets"
					 ORDER BY "plugin_id", "secret_key" FOR UPDATE`,
				)
				const pending = res.rows.flatMap((row) => {
					const pluginId = typeof row.plugin_id === 'string' ? row.plugin_id : undefined
					const secretKey = typeof row.secret_key === 'string' ? row.secret_key : undefined
					const jwe = typeof row.jwe === 'string' ? row.jwe : undefined
					if (!pluginId || !secretKey || !jwe) return []
					if (row.kid === nextKeyring.currentKid && headerKid(jwe) === nextKeyring.currentKid) {
						return []
					}
					return [{ pluginId, secretKey, jwe }]
				})
				await runSequential(pending, async (item) => {
					const nextJwe = await reencryptSecret(
						nextKeyring,
						{ pluginId: item.pluginId, secretKey: item.secretKey },
						item.jwe,
					)
					await tx.execute(
						`UPDATE "pluxum"."secrets" SET "jwe" = $3, "kid" = $4, "updated_at" = now()
						 WHERE "plugin_id" = $1 AND "secret_key" = $2`,
						[item.pluginId, item.secretKey, nextJwe, nextKeyring.currentKid],
					)
				})
				return pending.length
			}),
		)
		this.plaintextCache.clear()
		return rotated
	}
}

function headerKid(jwe: string): string | undefined {
	try {
		const kid = decodeProtectedHeader(jwe).kid
		return typeof kid === 'string' ? kid : undefined
	} catch {
		return undefined
	}
}

function isSecretKeyPair(value: unknown): value is SecretKeyPair {
	if (typeof value !== 'object' || value === null) return false
	const kid = Reflect.get(value, 'kid')
	const pub = Reflect.get(value, 'publicJwk')
	const priv = Reflect.get(value, 'privateJwk')
	return (
		typeof kid === 'string' &&
		kid.length > 0 &&
		typeof pub === 'object' &&
		pub !== null &&
		typeof priv === 'object' &&
		priv !== null
	)
}

/** Loads an X25519 keyring file (`PLUXUM_SECRET_KEY_FILE`) or creates one atomically with mode `0600`. */
export async function loadOrCreateKeyringFile(filePath: string): Promise<SecretKeyring> {
	const absPath = resolve(filePath)
	try {
		const parsed: unknown = JSON.parse(await readFile(absPath, 'utf8'))
		if (typeof parsed !== 'object' || parsed === null)
			throw new TypeError(`Invalid keyring JSON in "${absPath}"`)
		const currentKid = Reflect.get(parsed, 'currentKid')
		const keysObj = Reflect.get(parsed, 'keys')
		if (typeof currentKid !== 'string' || typeof keysObj !== 'object' || keysObj === null) {
			throw new TypeError(`Invalid keyring shape in "${absPath}"`)
		}
		const pairs: SecretKeyPair[] = []
		for (const entry of Object.values(keysObj)) {
			if (!isSecretKeyPair(entry)) throw new TypeError(`Invalid key pair entry in "${absPath}"`)
			pairs.push(entry)
		}
		return createKeyring(pairs, currentKid)
	} catch (error) {
		if (!isEnoent(error)) throw error
	}

	// A random ID, so a replaced keyring is told apart from the one the stored secrets need.
	const initial = await generateSecretKeyPair(`k-${randomUUID().slice(0, 8)}`)
	const keyring = createKeyring([initial], initial.kid)
	await mkdir(dirname(absPath), { recursive: true })
	const tmpPath = `${absPath}.${process.pid}.${randomUUID()}.tmp`
	await writeFile(tmpPath, `${JSON.stringify(keyring, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
	try {
		// `link` publishes the fully written file atomically and, unlike `rename`, fails when another
		// process created the keyring first; that keyring then wins and is loaded instead.
		await link(tmpPath, absPath)
	} catch (error) {
		if (isErrnoCode(error, 'EEXIST')) return loadOrCreateKeyringFile(filePath)
		// Filesystems without hard links: fall back to an atomic (last-writer-wins) rename.
		await rename(tmpPath, absPath)
	} finally {
		await unlink(tmpPath).catch(() => {})
	}
	await chmod(absPath, 0o600).catch(() => {})
	return keyring
}

function isErrnoCode(error: unknown, code: string): boolean {
	return typeof error === 'object' && error !== null && Reflect.get(error, 'code') === code
}
