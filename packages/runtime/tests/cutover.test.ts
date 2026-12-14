import {
	createCipheriv,
	createHmac,
	createPrivateKey,
	createPublicKey,
	diffieHellman,
	generateKeyPairSync,
	hkdfSync,
	randomBytes,
} from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterEach, describe, expect, it } from 'vitest'
import {
	createKeyring,
	decryptSecret,
	encryptSecret,
	generateSecretKeyPair,
} from '../src/secrets/jwe.ts'
import {
	buildMigratedConfigs,
	computePluxelVaultNamespaceKey,
	diffSchemaStructures,
	discoverPlugins,
	introspectSchemaStructure,
	mapPluxelIdentity,
	migrateVaultSecrets,
	parseSuperJson,
	readPluxelVaultSecrets,
	rewriteBaselineSchema,
	splitSqlStatements,
} from '../../../scripts/cutover-from-pluxel.mjs'

const REPO_ROOT = resolve(import.meta.dirname, '../../..')
const BECH32_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'

function bech32Polymod(values: number[]): number {
	const gen = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3]
	let chk = 1
	for (const v of values) {
		const top = chk >> 25
		chk = ((chk & 0x1ffffff) << 5) ^ v
		for (let i = 0; i < 5; i += 1) {
			if ((top >> i) & 1) chk ^= gen[i]
		}
	}
	return chk
}

function encodeBech32(hrp: string, dataBytes: Uint8Array): string {
	const data5: number[] = []
	let acc = 0
	let bits = 0
	for (const b of dataBytes) {
		acc = (acc << 8) | b
		bits += 8
		while (bits >= 5) {
			bits -= 5
			data5.push((acc >> bits) & 31)
		}
	}
	if (bits > 0) data5.push((acc << (5 - bits)) & 31)
	const expand: number[] = []
	for (let i = 0; i < hrp.length; i += 1) expand.push(hrp.charCodeAt(i) >> 5)
	expand.push(0)
	for (let i = 0; i < hrp.length; i += 1) expand.push(hrp.charCodeAt(i) & 31)
	const mod = bech32Polymod([...expand, ...data5, 0, 0, 0, 0, 0, 0]) ^ 1
	const checksum = Array.from({ length: 6 }, (_, i) => (mod >> (5 * (5 - i))) & 31)
	return `${hrp}1${[...data5, ...checksum].map((v) => BECH32_CHARSET[v]).join('')}`
}

function b64Unpadded(buf: Buffer): string {
	return buf.toString('base64').replaceAll('=', '')
}

function ageEncryptSingleX25519(recipientPubRaw: Buffer, plaintext: Buffer): Buffer {
	const ephem = generateKeyPairSync('x25519')
	const ephemPubDer = ephem.publicKey.export({ format: 'der', type: 'spki' })
	const ephemPubRaw = ephemPubDer.subarray(ephemPubDer.length - 32)
	const recSpki = Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), recipientPubRaw])
	const shared = diffieHellman({
		privateKey: ephem.privateKey,
		publicKey: createPublicKey({ key: recSpki, format: 'der', type: 'spki' }),
	})
	const wrapKey = Buffer.from(
		hkdfSync(
			'sha256',
			shared,
			Buffer.concat([ephemPubRaw, recipientPubRaw]),
			Buffer.from('age-encryption.org/v1/X25519'),
			32,
		),
	)
	const fileKey = randomBytes(16)
	const stanzaCipher = createCipheriv('chacha20-poly1305', wrapKey, Buffer.alloc(12, 0), {
		authTagLength: 16,
	})
	const stanzaBody = Buffer.concat([
		stanzaCipher.update(fileKey),
		stanzaCipher.final(),
		stanzaCipher.getAuthTag(),
	])
	const headerPrefix = `age-encryption.org/v1\n-> X25519 ${b64Unpadded(ephemPubRaw)}\n${b64Unpadded(stanzaBody)}\n---`
	const hmacKey = Buffer.from(
		hkdfSync('sha256', fileKey, Buffer.alloc(0), Buffer.from('header'), 32),
	)
	const mac = createHmac('sha256', hmacKey).update(headerPrefix, 'utf8').digest()

	const streamNonce = randomBytes(16)
	const streamKey = Buffer.from(
		hkdfSync('sha256', fileKey, streamNonce, Buffer.from('payload'), 32),
	)
	const chunkNonce = Buffer.alloc(12, 0)
	chunkNonce[11] = 1
	const payloadCipher = createCipheriv('chacha20-poly1305', streamKey, chunkNonce, {
		authTagLength: 16,
	})
	const encPayload = Buffer.concat([
		payloadCipher.update(plaintext),
		payloadCipher.final(),
		payloadCipher.getAuthTag(),
	])

	return Buffer.concat([
		Buffer.from(`${headerPrefix} ${b64Unpadded(mac)}\n`, 'utf8'),
		streamNonce,
		encPayload,
	])
}

const tempDirs: string[] = []
afterEach(async () => {
	await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('cutover-from-pluxel helpers', () => {
	it('maps migrated, multi-plugin, merged, retired, and unknown identities', async () => {
		const discovered = await discoverPlugins(REPO_ROOT)

		expect(mapPluxelIdentity('package:@pluxum/core::ForumCorePlugin', discovered)).toMatchObject({
			action: 'migrate',
			pluginId: 'core',
			targetSchema: 'plugin_core',
			migratedInCheckout: true,
		})
		expect(
			mapPluxelIdentity('package:@pluxum/auth::ForumAccountsPlugin', discovered),
		).toMatchObject({
			action: 'migrate',
			pluginId: 'accounts',
			targetSchema: 'plugin_accounts',
			migratedInCheckout: true,
		})
		expect(mapPluxelIdentity('package:@pluxum/auth::ForumAuthPlugin', discovered)).toMatchObject({
			action: 'migrate',
			pluginId: 'auth',
			migratedInCheckout: true,
		})
		expect(
			mapPluxelIdentity('package:@pluxum/reactions::ForumReactionsPlugin', discovered),
		).toMatchObject({
			action: 'merge',
			mergeTarget: 'posts',
			archiveSchema: 'pluxel_archive_reactions',
		})
		expect(mapPluxelIdentity('package:@pluxum/polls::ForumPollsPlugin', discovered)).toMatchObject({
			action: 'merge',
			mergeTarget: 'modes',
			archiveSchema: 'pluxel_archive_polls',
		})
		expect(
			mapPluxelIdentity('package:@pluxum/attachments::ForumStoragePlugin', discovered),
		).toMatchObject({ action: 'retire' })
		expect(mapPluxelIdentity('package:@pluxum/unknown-ext::FooPlugin', discovered)).toMatchObject({
			action: 'unknown',
		})
	})

	it('diffs schema structures cleanly and detects missing or altered objects', async () => {
		const db = new PGlite()
		await db.waitReady
		try {
			const baseline = `
				CREATE SCHEMA IF NOT EXISTS "plugin_demo";
				--> statement-breakpoint
				CREATE TABLE "plugin_demo"."items" (
					"id" uuid PRIMARY KEY NOT NULL,
					"label" text DEFAULT 'ok' NOT NULL
				);
				--> statement-breakpoint
				CREATE INDEX "items_label_idx" ON "plugin_demo"."items" USING btree ("label");
			`
			await splitSqlStatements(baseline).reduce(
				(chain, stmt) => chain.then(() => db.query(stmt).then(() => undefined)),
				Promise.resolve(),
			)
			const scratchSql = rewriteBaselineSchema(baseline, 'plugin_demo', 'scratch_demo')
			await splitSqlStatements(scratchSql).reduce(
				(chain, stmt) => chain.then(() => db.query(stmt).then(() => undefined)),
				Promise.resolve(),
			)

			const actual = await introspectSchemaStructure(db, 'plugin_demo', {
				extraNormalizeSchemas: ['scratch_demo'],
			})
			const expected = await introspectSchemaStructure(db, 'scratch_demo', {
				extraNormalizeSchemas: ['plugin_demo'],
			})
			expect(diffSchemaStructures(actual, expected)).toEqual([])

			await db.query(`ALTER TABLE "plugin_demo"."items" ADD COLUMN "extra" integer`)
			const drifted = await introspectSchemaStructure(db, 'plugin_demo', {
				extraNormalizeSchemas: ['scratch_demo'],
			})
			const diffs = diffSchemaStructures(drifted, expected)
			expect(diffs.length).toBeGreaterThan(0)
			expect(diffs.some((d: string) => d.includes('items.extra'))).toBe(true)
		} finally {
			await db.close()
		}
	})

	it('decrypts Pluxel age+PVLT2 vault secrets and seals compatible JWEs for PgSecretStore', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'pluxum-cutover-vault-'))
		tempDirs.push(dir)
		await mkdir(join(dir, 'security'), { recursive: true })
		await mkdir(join(dir, 'global'), { recursive: true })

		const kp = generateKeyPairSync('x25519')
		const privDer = kp.privateKey.export({ format: 'der', type: 'pkcs8' })
		const pubDer = kp.publicKey.export({ format: 'der', type: 'spki' })
		const ageIdentity = encodeBech32(
			'age-secret-key-',
			privDer.subarray(privDer.length - 32),
		).toUpperCase()
		const pubRaw = pubDer.subarray(pubDer.length - 32)

		const dek = randomBytes(32)
		await writeFile(
			join(dir, 'security/identity.json'),
			JSON.stringify({ version: 1, vault: { hostIdentity: ageIdentity } }),
		)
		await writeFile(join(dir, 'global/keys.age'), ageEncryptSingleX25519(pubRaw, dek))

		const authOwner = {
			ownerId: 'package:@pluxum/auth::ForumAuthPlugin',
			address: {
				definition: {
					entry: { kind: 'package-root', packageName: '@pluxum/auth' },
					exportName: 'ForumAuthPlugin',
				},
				variant: 'default',
			},
		}
		const authNs = computePluxelVaultNamespaceKey(authOwner.address)
		const snapshot = Buffer.from(
			JSON.stringify({
				kind: 'pluxel.vault.snapshot',
				version: 2,
				namespaces: {
					[authNs]: {
						kv: { 'oidc-client-secret': 'super-oidc-secret' },
						revisions: { 'oidc-client-secret': 1 },
					},
				},
			}),
			'utf8',
		)
		const iv = randomBytes(12)
		const cipher = createCipheriv('aes-256-gcm', dek, iv)
		const ct = Buffer.concat([cipher.update(snapshot), cipher.final()])
		const stateEnc = Buffer.concat([Buffer.from('PVLT2', 'utf8'), iv, ct, cipher.getAuthTag()])
		await writeFile(join(dir, 'global/state.enc'), stateEnc)

		// Also sanity check private key import compatibility
		expect(createPrivateKey({ key: privDer, format: 'der', type: 'pkcs8' }).type).toBe('private')

		const vault = await readPluxelVaultSecrets(dir, [authOwner])
		expect(vault.present).toBe(true)
		expect(vault.secrets).toHaveLength(1)
		expect(vault.secrets[0].entries['oidc-client-secret']).toBe('super-oidc-secret')

		const pair = await generateSecretKeyPair('k1')
		const keyring = createKeyring([pair], 'k1')
		const jwe = await encryptSecret(
			pair.publicJwk,
			pair.kid,
			{ pluginId: 'auth', secretKey: 'oidc-client-secret' },
			String(vault.secrets[0].entries['oidc-client-secret']),
		)
		expect(
			await decryptSecret(keyring, { pluginId: 'auth', secretKey: 'oidc-client-secret' }, jwe),
		).toBe('super-oidc-secret')
	})

	it('merges auth env defaults and omits incomplete auth.oidc when env is absent', async () => {
		const discovered = await discoverPlugins(REPO_ROOT)
		const doc = parseSuperJson(
			JSON.stringify({
				json: {
					version: 4,
					plugins: [
						{
							owner: {
								definition: {
									entry: { kind: 'package-root', packageName: '@pluxum/auth' },
									exportName: 'ForumAuthPlugin',
								},
								variant: 'default',
							},
							config: { oidc: { buttonLabel: 'Zitadel' } },
						},
					],
				},
			}),
		)
		const pluginsList = Array.isArray(doc.plugins) ? doc.plugins : []
		const noEnv = buildMigratedConfigs(pluginsList, discovered, {})
		expect(noEnv.configs.has('auth')).toBe(false)
		expect(noEnv.warnings.length).toBe(1)

		const withEnv = buildMigratedConfigs(pluginsList, discovered, {
			FORUM_PUBLIC_ORIGIN: 'https://forum.example.com',
			FORUM_OIDC_ISSUER: 'https://auth.example.com',
			FORUM_OIDC_CLIENT_ID: 'client-123',
		})
		expect(withEnv.configs.get('auth')).toEqual({
			publicOrigin: 'https://forum.example.com',
			oidc: {
				issuer: 'https://auth.example.com',
				clientId: 'client-123',
				buttonLabel: 'Zitadel',
			},
		})
	})

	it('migrates ForumStoragePlugin configs (saved-first over S3_BUCKETS) and Vault S3 credentials', async () => {
		const discovered = await discoverPlugins(REPO_ROOT)
		const rawPlugins = [
			{
				owner: {
					definition: {
						entry: { kind: 'package-root', packageName: '@pluxum/attachments' },
						exportName: 'ForumAttachmentsPlugin',
					},
					variant: 'default',
				},
				config: { bucketId: 'media', attachmentMaxMiB: 10 },
			},
			{
				owner: {
					definition: {
						entry: { kind: 'package-root', packageName: '@pluxum/attachments' },
						exportName: 'ForumStoragePlugin',
					},
					variant: 'default',
				},
				config: {
					buckets: [
						{
							id: 'media',
							backend: {
								type: 'remote',
								endpoint: 'http://127.0.0.1:19000/pluxum-media',
								region: 'us-east-1',
								credentials: { type: 'vault', namespace: 'forum-storage' },
							},
						},
					],
				},
			},
		]

		const migrated = buildMigratedConfigs(rawPlugins, discovered, {
			S3_BUCKETS: JSON.stringify([
				{
					id: 'media',
					backend: {
						type: 'remote',
						endpoint: 'http://ignored.example/bucket',
						credentials: { type: 'anonymous' },
					},
				},
			]),
		})
		expect(migrated.warnings).toEqual([])
		expect(migrated.configs.get('storage')).toEqual({
			buckets: [
				{
					id: 'media',
					backend: {
						type: 'remote',
						endpoint: 'http://127.0.0.1:19000/pluxum-media',
						region: 'us-east-1',
						credentials: { type: 'vault', namespace: 'forum-storage' },
					},
				},
			],
			activeBucketId: 'media',
			legacyObjectCompat: true,
			source: 'pluxel-cutover',
		})

		// When ForumStoragePlugin is absent in config.json, S3_BUCKETS env is migrated; if both absent, defaults to .pluxel/s3.
		const fromEnvOnly = buildMigratedConfigs([rawPlugins[0]], discovered, {
			S3_BUCKETS: JSON.stringify([
				{
					id: 'media',
					backend: {
						type: 'remote',
						endpoint: 'http://127.0.0.1:19000/from-env',
						credentials: { type: 'anonymous' },
					},
				},
			]),
		})
		expect(fromEnvOnly.configs.get('storage')).toMatchObject({
			activeBucketId: 'media',
			buckets: [{ id: 'media', backend: { endpoint: 'http://127.0.0.1:19000/from-env' } }],
		})

		const defaultLocal = buildMigratedConfigs(
			[
				{
					owner: rawPlugins[0].owner,
					config: { bucketId: 'default' },
				},
			],
			discovered,
			{},
		)
		expect(defaultLocal.configs.get('storage')).toMatchObject({
			activeBucketId: 'default',
			buckets: [
				{
					id: 'default',
					backend: { type: 'local', rootDir: '.pluxel/s3', bucketName: 'local', syncWrites: true },
				},
			],
		})

		// Vault S3 credentials in both hashed `~forum-storage` and bare `forum-storage` namespaces are migrated.
		const dir = await mkdtemp(join(tmpdir(), 'pluxum-cutover-s3-vault-'))
		tempDirs.push(dir)
		await mkdir(join(dir, 'security'), { recursive: true })
		await mkdir(join(dir, 'global'), { recursive: true })

		const kp = generateKeyPairSync('x25519')
		const privDer = kp.privateKey.export({ format: 'der', type: 'pkcs8' })
		const pubDer = kp.publicKey.export({ format: 'der', type: 'spki' })
		const ageIdentity = encodeBech32(
			'age-secret-key-',
			privDer.subarray(privDer.length - 32),
		).toUpperCase()
		const pubRaw = pubDer.subarray(pubDer.length - 32)
		const dek = randomBytes(32)
		await writeFile(
			join(dir, 'security/identity.json'),
			JSON.stringify({ version: 1, vault: { hostIdentity: ageIdentity } }),
		)
		await writeFile(join(dir, 'global/keys.age'), ageEncryptSingleX25519(pubRaw, dek))

		const storageOwner = {
			ownerId: 'package:@pluxum/attachments::ForumStoragePlugin',
			address: {
				definition: {
					entry: { kind: 'package-root', packageName: '@pluxum/attachments' },
					exportName: 'ForumStoragePlugin',
				},
				variant: 'default',
			},
		}
		const storageNs = `${computePluxelVaultNamespaceKey(storageOwner.address)}~forum-storage`
		const snapshot = Buffer.from(
			JSON.stringify({
				kind: 'pluxel.vault.snapshot',
				version: 2,
				namespaces: {
					[storageNs]: {
						kv: {
							's3.media.credentials': {
								accessKeyId: 'synth-key-id',
								secretAccessKey: 'synth-secret-key',
							},
						},
						revisions: { 's3.media.credentials': 1 },
					},
					'forum-storage': {
						kv: {
							's3.credentials': {
								accessKeyId: 'bare-key-id',
								secretAccessKey: 'bare-secret-key',
							},
						},
						revisions: { 's3.credentials': 1 },
					},
				},
			}),
			'utf8',
		)
		const iv = randomBytes(12)
		const cipher = createCipheriv('aes-256-gcm', dek, iv)
		const ct = Buffer.concat([cipher.update(snapshot), cipher.final()])
		await writeFile(
			join(dir, 'global/state.enc'),
			Buffer.concat([Buffer.from('PVLT2', 'utf8'), iv, ct, cipher.getAuthTag()]),
		)

		const vaultResult = await readPluxelVaultSecrets(dir, [storageOwner])
		expect(vaultResult.skippedRetired).toEqual([])
		expect(vaultResult.unknownNamespaces).toEqual([])

		const secretMigration = migrateVaultSecrets(vaultResult, discovered)
		expect(secretMigration.migratedSecrets).toEqual(
			expect.arrayContaining([
				{
					pluginId: 'storage',
					secretKey: 'forum-storage:s3.media.credentials',
					plaintext: JSON.stringify({
						accessKeyId: 'synth-key-id',
						secretAccessKey: 'synth-secret-key',
					}),
				},
				{
					pluginId: 'storage',
					secretKey: 'forum-storage:s3.credentials',
					plaintext: JSON.stringify({
						accessKeyId: 'bare-key-id',
						secretAccessKey: 'bare-secret-key',
					}),
				},
			]),
		)
	})
})
