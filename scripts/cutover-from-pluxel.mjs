#!/usr/bin/env node
/**
 * Cutover script from Pluxel (v1) to Pluxum v2 single-process runtime.
 *
 * Performs:
 *   1. Exports all plugin configs from Pluxel host config.json and all Vault secrets
 *      (decrypting age + PVLT2 AES-GCM in memory, never writing plaintext to disk),
 *      sealing secrets with the new site's X25519 keyring (JWE).
 *   2. Prints (and optionally runs with `--backup <file>`) a full pg_dump backup.
 *   3. In a single PostgreSQL transaction:
 *      - Drops `pluxel_outbox_*` triggers (and any Pluxel triggers on plugin tables)
 *      - REASSIGN OWNED / DROP OWNED / DROP ROLE for all `pluxel_*` roles
 *        (auto-skipping DROP ROLE if another database on the same cluster still depends on it)
 *      - Renames each live plugin schema to `plugin_<id>`
 *      - Archives merged plugin schemas to `pluxel_archive_<name>` (preserves data)
 *      - Retires `pluxel_system` to `pluxel_archive_system`
 *      - Ensures `pluxum` system schema tables exist
 *      - Verifies every discovered migrated plugin's `migrations/0000_baseline.sql` against
 *        the renamed `plugin_<id>` schema via a scratch schema diff (aborts on mismatch)
 *      - Registers `0000_baseline.sql` + SHA-256 in `pluxum.migrations` without executing it
 *      - Imports configs into `pluxum.config` and JWE-sealed secrets into `pluxum.secrets`
 *   4. Prints §14.3 smoke checks and a rollback recipe.
 *
 * Safety:
 *   - `--dry-run` executes read-only SELECTs on PostgreSQL + in-memory PGlite baseline diffs,
 *     never modifying the database or writing files to disk.
 *   - Refuses non-dry-run execution against a database named `pluxum` unless `--i-mean-production`
 *     is explicitly passed.
 *   - Never prints secret values or `mise.local.toml`.
 */

import { spawn } from 'node:child_process'
import {
	createDecipheriv,
	createHash,
	createHmac,
	createPrivateKey,
	createPublicKey,
	diffieHellman,
	hkdfSync,
} from 'node:crypto'
import { createWriteStream, existsSync } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { chmod, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const defaultRepoRoot = resolve(import.meta.dirname, '..')

const KNOWN_MERGED_PLUGINS = new Map([
	[
		'package:@pluxum/reactions::ForumReactionsPlugin',
		{ mergeTarget: 'posts', configKey: 'reactions', archiveName: 'pluxel_archive_reactions' },
	],
	[
		'package:@pluxum/reads::ForumReadsPlugin',
		{ mergeTarget: 'posts', configKey: null, archiveName: 'pluxel_archive_reads' },
	],
	[
		'package:@pluxum/drafts::ForumDraftsPlugin',
		{ mergeTarget: 'posts', configKey: null, archiveName: 'pluxel_archive_drafts' },
	],
	[
		'package:@pluxum/revive::ForumRevivePlugin',
		{ mergeTarget: 'posts', configKey: 'revive', archiveName: 'pluxel_archive_revive' },
	],
	[
		'package:@pluxum/solved::ForumSolvedPlugin',
		{ mergeTarget: 'posts', configKey: null, archiveName: 'pluxel_archive_solved' },
	],
	[
		'package:@pluxum/anonymous::ForumAnonymousPlugin',
		{ mergeTarget: 'modes', configKey: 'anonymous', archiveName: 'pluxel_archive_anonymous' },
	],
	[
		'package:@pluxum/live::ForumLivePlugin',
		{ mergeTarget: 'modes', configKey: null, archiveName: 'pluxel_archive_live' },
	],
	[
		'package:@pluxum/polls::ForumPollsPlugin',
		{ mergeTarget: 'modes', configKey: null, archiveName: 'pluxel_archive_polls' },
	],
	[
		'package:@pluxum/schedule::ForumSchedulePlugin',
		{ mergeTarget: 'modes', configKey: 'schedule', archiveName: 'pluxel_archive_schedule' },
	],
	[
		'package:@pluxum/wiki::ForumWikiPlugin',
		{ mergeTarget: 'modes', configKey: null, archiveName: 'pluxel_archive_wiki' },
	],
])

const KNOWN_IDENTITY_OVERRIDES = new Map([
	['package:@pluxum/core::ForumCorePlugin', 'core'],
	['package:@pluxum/core::ForumMarkdownPlugin', 'markdown'],
	['package:@pluxum/core::ForumCachePlugin', 'cache'],
	['package:@pluxum/auth::ForumAuthPlugin', 'auth'],
	['package:@pluxum/auth::ForumAccountsPlugin', 'accounts'],
	['package:@pluxum/api::ForumApiPlugin', 'api'],
	['package:@pluxum/posts::ForumPostsPlugin', 'posts'],
	['package:@pluxum/attachments::ForumAttachmentsPlugin', 'attachments'],
	['package:@pluxum/moderation::ForumModerationPlugin', 'moderation'],
])

const LEGACY_STORAGE_OWNER_IDS = new Set([
	'package:@pluxum/attachments::ForumStoragePlugin',
	'package:@pluxum/storage::ForumStoragePlugin',
	'package:@pluxel/plugin-storage::S3Plugin',
])

const DEFAULT_PLUXEL_LOCAL_BUCKET = {
	id: 'default',
	backend: {
		type: 'local',
		rootDir: '.pluxel/s3',
		bucketName: 'local',
		syncWrites: true,
	},
}

const KNOWN_RETIRED_PLUGINS = new Map([
	['package:@pluxum/redis::ForumRedisPlugin', 'Replaced by @pluxum/runtime REDIS_CONNECTIONS env'],
	[
		'package:@pluxum/attachments::ForumStoragePlugin',
		'Migrated to @pluxum/runtime storage config/secrets',
	],
	[
		'package:@pluxum/storage::ForumStoragePlugin',
		'Migrated to @pluxum/runtime storage config/secrets',
	],
	[
		'package:@pluxel/plugin-storage::S3Plugin',
		'Migrated to @pluxum/runtime storage config/secrets',
	],
	['package:@pluxum/moderation::ForumRatesPlugin', 'Replaced by @pluxum/runtime rates manager'],
])

/** Known legacy plugin owner addresses used to reverse-lookup hashed Pluxel Vault namespaces. */
const KNOWN_VAULT_OWNER_SEEDS = [
	{ packageName: '@pluxum/auth', exportName: 'ForumAuthPlugin' },
	{ packageName: '@pluxum/auth', exportName: 'ForumAccountsPlugin' },
	{ packageName: '@pluxum/mail', exportName: 'ForumMailPlugin' },
	{ packageName: '@pluxum/push', exportName: 'ForumPushPlugin' },
	{ packageName: '@pluxum/agents', exportName: 'ForumAgentsPlugin' },
	{ packageName: '@pluxum/attachments', exportName: 'ForumStoragePlugin' },
	{ packageName: '@pluxum/attachments', exportName: 'ForumAttachmentsPlugin' },
	{ packageName: '@pluxum/storage', exportName: 'ForumStoragePlugin' },
	{ packageName: '@pluxel/plugin-storage', exportName: 'S3Plugin' },
	{ packageName: '@pluxum/core', exportName: 'ForumCorePlugin' },
	{ packageName: '@pluxum/posts', exportName: 'ForumPostsPlugin' },
	{ packageName: '@pluxum/modes', exportName: 'ForumModesPlugin' },
	{ packageName: '@pluxum/activitypub', exportName: 'ForumActivityPubPlugin' },
]

export function quoteIdent(ident) {
	return `"${String(ident).replaceAll('"', '""')}"`
}

export function pluginIdToSchemaName(pluginId) {
	return `plugin_${String(pluginId).replaceAll('-', '_')}`
}

export function sha256Hex(content) {
	return createHash('sha256').update(content, 'utf8').digest('hex')
}

function runSequential(items, fn) {
	return items.reduce((chain, item, idx) => chain.then(() => fn(item, idx)), Promise.resolve())
}

export function splitSqlStatements(sql) {
	return sql
		.split('--> statement-breakpoint')
		.map((part) => part.trim())
		.filter((part) => part.length > 0)
}

/**
 * Rewrites schema references of `"plugin_<id>"` inside baseline SQL to a scratch schema name
 * without altering the original file bytes used for SHA-256 verification.
 */
export function rewriteBaselineSchema(sql, targetSchema, scratchSchema) {
	const quotedTarget = quoteIdent(targetSchema)
	const quotedScratch = quoteIdent(scratchSchema)
	return sql
		.replaceAll(quotedTarget, quotedScratch)
		.replaceAll(`${targetSchema}.`, `${scratchSchema}.`)
}

/** Parses `package:@scope/pkg::ClassName` (or `source:...::ClassName`) into structured parts. */
export function parsePluxelOwnerId(ownerId) {
	if (typeof ownerId !== 'string') return null
	const sep = ownerId.indexOf('::')
	if (sep <= 0) return null
	const left = ownerId.slice(0, sep)
	const exportName = ownerId.slice(sep + 2)
	if (left.startsWith('package:')) {
		const packageName = left.slice('package:'.length)
		return { kind: 'package', packageName, exportName, ownerId }
	}
	if (left.startsWith('source:')) {
		return { kind: 'source', sourcePath: left.slice('source:'.length), exportName, ownerId }
	}
	return null
}

/** Format a Pluxel NodeAddress object (from config.json) into `package:@scope/pkg::ClassName`. */
export function formatOwnerAddress(owner) {
	const entry = owner?.definition?.entry
	const exportName = owner?.definition?.exportName
	if (!entry || typeof exportName !== 'string') return null
	if (entry.kind === 'package-root' && typeof entry.packageName === 'string') {
		return `package:${entry.packageName}::${exportName}`
	}
	if (
		entry.kind === 'package-subpath' &&
		typeof entry.packageName === 'string' &&
		typeof entry.subpath === 'string'
	) {
		return `package:${entry.packageName}${entry.subpath.slice(1)}::${exportName}`
	}
	if (
		entry.kind === 'source-entry' &&
		typeof entry.sourceSpace === 'string' &&
		typeof entry.path === 'string'
	) {
		return `source:${entry.sourceSpace}/${entry.path}::${exportName}`
	}
	return null
}

/** Computes Pluxel's `plugin-<sha256>` vault namespace key from a PluginNodeAddress. */
export function computePluxelVaultNamespaceKey(nodeAddress) {
	const encoder = new TextEncoder()
	const entry = nodeAddress?.definition?.entry
	const exportName = nodeAddress?.definition?.exportName
	if (!entry || typeof exportName !== 'string') {
		throw new TypeError('Invalid PluginNodeAddress')
	}
	const fields =
		entry.kind === 'package-root'
			? [entry.packageName, exportName]
			: entry.kind === 'package-subpath'
				? [entry.packageName, entry.subpath, exportName]
				: [entry.sourceSpace, entry.path, exportName]
	if (nodeAddress.variant === 'fork') {
		fields.push(nodeAddress.forkId)
	}
	const tag =
		entry.kind === 'package-root'
			? nodeAddress.variant === 'default'
				? 0x21
				: 0x22
			: entry.kind === 'package-subpath'
				? nodeAddress.variant === 'default'
					? 0x25
					: 0x26
				: nodeAddress.variant === 'default'
					? 0x23
					: 0x24
	const encodedFields = fields.map((f) => encoder.encode(f))
	const buf = new Uint8Array(2 + encodedFields.reduce((acc, f) => acc + 4 + f.length, 0))
	const view = new DataView(buf.buffer)
	buf[0] = 1
	buf[1] = tag
	let offset = 2
	for (const field of encodedFields) {
		view.setUint32(offset, field.length)
		offset += 4
		buf.set(field, offset)
		offset += field.length
	}
	return `plugin-${createHash('sha256').update(buf).digest('hex')}`
}

const SOURCE_PLUGIN_ID_RE = /definePlugin\(\s*\{\s*id:\s*'([a-z0-9-]+)'/g

/**
 * Reads every baseline of one package: `migrations/0000_baseline.sql` and, for packages that hold
 * several plugins, `migrations/<old-package-dir>/0000_baseline.sql`. Each baseline belongs to the
 * plugin whose schema it creates, which is not always the package's own plugin ID.
 */
async function readBaselines(dirPath, pkgPluginId) {
	const migrationsDir = resolve(dirPath, 'migrations')
	const sections = [migrationsDir]
	for (const entry of await readdir(migrationsDir, { withFileTypes: true }).catch(() => [])) {
		if (entry.isDirectory()) sections.push(resolve(migrationsDir, entry.name))
	}
	const found = await Promise.all(
		sections
			.toSorted((a, b) => a.localeCompare(b))
			.map(async (section) => {
				const baselinePath = resolve(section, '0000_baseline.sql')
				if (!existsSync(baselinePath)) return null
				const sql = await readFile(baselinePath, 'utf8')
				const schemaMatch =
					sql.match(/CREATE\s+SCHEMA\s+IF\s+NOT\s+EXISTS\s+"(plugin_[a-z0-9_]+)"/i) ??
					sql.match(/CREATE\s+TABLE\s+"(plugin_[a-z0-9_]+)"\./i)
				const schemaName =
					schemaMatch?.[1] ?? (pkgPluginId ? pluginIdToSchemaName(pkgPluginId) : null)
				let dbPluginId = pkgPluginId
				if (schemaName && (!dbPluginId || pluginIdToSchemaName(dbPluginId) !== schemaName)) {
					// A schema other than the package plugin's own: `@pluxum/core`'s accounts migrations
					// create "plugin_accounts".
					dbPluginId = schemaName.slice('plugin_'.length).replaceAll('_', '-')
				}
				if (!dbPluginId || !schemaName) return null
				return {
					pluginId: dbPluginId,
					schemaName,
					filename: '0000_baseline.sql',
					path: baselinePath,
					sql,
					sha256: sha256Hex(sql),
				}
			}),
	)
	const baselines = found.filter((baseline) => baseline !== null)
	return baselines
}

/** The IDs of every `definePlugin({ id })` under a package's `src/`: a package may hold several. */
async function readSourcePluginIds(dirPath) {
	const files = await readdir(resolve(dirPath, 'src'), { recursive: true }).catch(() => [])
	const ids = []
	await runSequential(
		files.filter((file) => /\.tsx?$/.test(file)).toSorted((a, b) => a.localeCompare(b)),
		async (file) => {
			const source = await readFile(resolve(dirPath, 'src', file), 'utf8')
			for (const match of source.matchAll(SOURCE_PLUGIN_ID_RE)) ids.push(match[1])
		},
	)
	return ids
}

/**
 * Discovers plugins in `plugins/*`, resolving every plugin a package holds:
 *   - the package's `package.json#pluxum.id` and each `definePlugin({ id })` in its `src/`
 *     (`@pluxum/core` also holds `auth`, `accounts`, `api` and `footer`);
 *   - baselines in `migrations/0000_baseline.sql` and `migrations/<dir>/0000_baseline.sql`,
 *     attached to the plugin whose schema they create.
 */
export async function discoverPlugins(repoRoot = defaultRepoRoot) {
	const pluginsDir = resolve(repoRoot, 'plugins')
	const entries = await readdir(pluginsDir, { withFileTypes: true }).catch(() => [])
	const byId = new Map()
	const byPackageName = new Map()
	const directories = new Set()

	await runSequential(
		entries.filter((e) => e.isDirectory()).toSorted((a, b) => a.name.localeCompare(b.name)),
		async (entry) => {
			const dirName = entry.name
			directories.add(dirName)
			const dirPath = resolve(pluginsDir, dirName)
			const pkgPath = resolve(dirPath, 'package.json')
			if (!existsSync(pkgPath)) return
			const pkg = JSON.parse(await readFile(pkgPath, 'utf8'))
			const pkgName = typeof pkg.name === 'string' ? pkg.name : `@pluxum/${dirName}`
			const pluxumMeta = pkg.pluxum && typeof pkg.pluxum === 'object' ? pkg.pluxum : null
			const pkgPluginId = typeof pluxumMeta?.id === 'string' ? pluxumMeta.id : null

			const baselines = await readBaselines(dirPath, pkgPluginId)
			const baselineOf = (pluginId) =>
				baselines.find((candidate) => candidate.pluginId === pluginId) ?? null

			const pkgInfo = {
				dirName,
				dirPath,
				packageName: pkgName,
				pkgPluginId,
				legacyExtId: typeof pluxumMeta?.legacyExtId === 'string' ? pluxumMeta.legacyExtId : null,
				migrated: pluxumMeta !== null,
				baseline: baselines[0] ?? null,
			}
			byPackageName.set(pkgName, pkgInfo)

			const pluginIds = new Set([
				...(pkgPluginId ? [pkgPluginId] : []),
				...(pluxumMeta === null ? [] : await readSourcePluginIds(dirPath)),
				...baselines.map((baseline) => baseline.pluginId),
			])
			for (const id of pluginIds) {
				if (byId.has(id)) continue
				byId.set(id, {
					id,
					packageName: pkgName,
					dirName,
					migrated: true,
					baseline: baselineOf(id),
				})
			}
		},
	)

	return { byId, byPackageName, directories }
}

/**
 * Maps a Pluxel `owner_id` (e.g. `package:@pluxum/core::ForumCorePlugin`) to its v2 target.
 */
export function mapPluxelIdentity(ownerId, discovered) {
	const merged = KNOWN_MERGED_PLUGINS.get(ownerId)
	if (merged) {
		return {
			action: 'merge',
			ownerId,
			mergeTarget: merged.mergeTarget,
			configKey: merged.configKey,
			archiveSchema: merged.archiveName,
		}
	}

	const retired = KNOWN_RETIRED_PLUGINS.get(ownerId)
	if (retired) {
		return {
			action: 'retire',
			ownerId,
			reason: retired,
		}
	}

	const parsed = parsePluxelOwnerId(ownerId)
	if (!parsed) {
		return { action: 'unknown', ownerId, reason: 'Unrecognized owner_id syntax' }
	}

	if (parsed.kind === 'package' && parsed.packageName.startsWith('@pluxel/')) {
		return { action: 'retire', ownerId, reason: 'Pluxel framework plugin' }
	}

	const overrideId = KNOWN_IDENTITY_OVERRIDES.get(ownerId)
	if (overrideId) {
		const info = discovered.byId.get(overrideId)
		return {
			action: 'migrate',
			ownerId,
			pluginId: overrideId,
			targetSchema: pluginIdToSchemaName(overrideId),
			migratedInCheckout: info?.migrated ?? false,
			baseline: info?.baseline ?? null,
		}
	}

	if (parsed.kind === 'package' && parsed.packageName.startsWith('@pluxum/')) {
		const slug = parsed.packageName.slice('@pluxum/'.length)
		const pkgInfo = discovered.byPackageName.get(parsed.packageName)
		if (pkgInfo) {
			const pluginId = pkgInfo.pkgPluginId ?? slug
			const idInfo = discovered.byId.get(pluginId)
			return {
				action: 'migrate',
				ownerId,
				pluginId,
				targetSchema: pluginIdToSchemaName(pluginId),
				migratedInCheckout: idInfo?.migrated ?? pkgInfo.migrated,
				baseline: idInfo?.baseline ?? pkgInfo.baseline ?? null,
			}
		}
		// A package merged into another (`@pluxum/footer` now lives in `@pluxum/core`) keeps its plugin ID.
		if (discovered.directories.has(slug) || discovered.byId.has(slug)) {
			const idInfo = discovered.byId.get(slug)
			return {
				action: 'migrate',
				ownerId,
				pluginId: slug,
				targetSchema: pluginIdToSchemaName(slug),
				migratedInCheckout: idInfo?.migrated ?? false,
				baseline: idInfo?.baseline ?? null,
			}
		}
	}

	return {
		action: 'unknown',
		ownerId,
		reason: 'No matching plugin or merged mapping found in checkout',
	}
}

// ---------------------------------------------------------------------------
// SuperJSON minimal parser (handles Pluxel host config.json `{ json, meta }`)
// ---------------------------------------------------------------------------

function setAtPath(root, pathParts, value) {
	let cur = root
	for (let i = 0; i < pathParts.length - 1; i += 1) {
		const key = pathParts[i]
		if (cur === null || typeof cur !== 'object') return
		cur = cur[key]
	}
	const last = pathParts[pathParts.length - 1]
	if (cur !== null && typeof cur === 'object' && last !== undefined) {
		cur[last] = value
	}
}

function getAtPath(root, pathParts) {
	let cur = root
	for (const key of pathParts) {
		if (cur === null || typeof cur !== 'object') return undefined
		cur = cur[key]
	}
	return cur
}

function unescapePath(pathStr) {
	return pathStr.split('.').map((seg) => seg.replaceAll('\\.', '.'))
}

function reviveSuperJsonValue(value, annotation) {
	if (annotation === 'Date') return new Date(value)
	if (annotation === 'undefined') return undefined
	if (annotation === 'bigint') return BigInt(value)
	if (annotation === 'set') return new Set(value)
	if (annotation === 'map') return new Map(value)
	if (annotation === 'regexp') {
		const match = /^\/(.*)\/([a-z]*)$/.exec(String(value))
		return match ? new RegExp(match[1], match[2]) : value
	}
	return value
}

export function parseSuperJson(text) {
	const parsed = JSON.parse(text)
	if (!parsed || typeof parsed !== 'object') return parsed
	if (!Object.hasOwn(parsed, 'json')) return parsed
	const root = structuredClone(parsed.json)
	const valuesMeta = parsed.meta?.values
	if (valuesMeta && typeof valuesMeta === 'object') {
		for (const [pathStr, ann] of Object.entries(valuesMeta)) {
			const parts = unescapePath(pathStr)
			const kind = Array.isArray(ann) ? ann[0] : ann
			const current = getAtPath(root, parts)
			setAtPath(root, parts, reviveSuperJsonValue(current, kind))
		}
	}
	return root
}

// ---------------------------------------------------------------------------
// Pure Node 24 age v1 X25519 decryption + Pluxel PVLT2 Vault decryption
// ---------------------------------------------------------------------------

const BECH32_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'

function bech32Polymod(values) {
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

function bech32HrpExpand(hrp) {
	const ret = []
	for (let i = 0; i < hrp.length; i += 1) ret.push(hrp.charCodeAt(i) >> 5)
	ret.push(0)
	for (let i = 0; i < hrp.length; i += 1) ret.push(hrp.charCodeAt(i) & 31)
	return ret
}

export function decodeBech32AgeKey(encoded) {
	const trimmed = encoded.trim()
	const lower = trimmed.toLowerCase()
	const sep = lower.lastIndexOf('1')
	if (sep < 1 || sep + 7 > lower.length) {
		throw new Error('Invalid age bech32 identity string')
	}
	const hrp = lower.slice(0, sep)
	const data = []
	for (let i = sep + 1; i < lower.length; i += 1) {
		const val = BECH32_CHARSET.indexOf(lower[i])
		if (val === -1) throw new Error('Invalid bech32 character in age key')
		data.push(val)
	}
	if (bech32Polymod(bech32HrpExpand(hrp).concat(data)) !== 1) {
		throw new Error('Invalid bech32 checksum in age key')
	}
	const payload5 = data.slice(0, -6)
	let acc = 0
	let bits = 0
	const bytes = []
	for (const val of payload5) {
		acc = (acc << 5) | val
		bits += 5
		if (bits >= 8) {
			bits -= 8
			bytes.push((acc >> bits) & 0xff)
		}
	}
	if (bits >= 5 || ((acc << (8 - bits)) & 0xff) !== 0) {
		throw new Error('Invalid bech32 padding in age key')
	}
	return { hrp, bytes: Buffer.from(bytes) }
}

const X25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex')
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex')

function decodeAgeBase64(b64) {
	const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4)
	return Buffer.from(padded, 'base64')
}

function chacha20Poly1305Decrypt(key32, nonce12, ciphertextWithTag) {
	if (ciphertextWithTag.length < 16) throw new Error('Ciphertext too short')
	const ct = ciphertextWithTag.subarray(0, ciphertextWithTag.length - 16)
	const tag = ciphertextWithTag.subarray(ciphertextWithTag.length - 16)
	const decipher = createDecipheriv('chacha20-poly1305', key32, nonce12, { authTagLength: 16 })
	decipher.setAuthTag(tag)
	return Buffer.concat([decipher.update(ct), decipher.final()])
}

/** Decrypts an age v1 binary (or ASCII-armored) X25519 payload using an `AGE-SECRET-KEY-1...` identity. */
export function decryptAgeX25519(ageIdentities, rawBytes) {
	let data = Buffer.isBuffer(rawBytes) ? rawBytes : Buffer.from(rawBytes)
	const asText = data.toString('utf8')
	if (asText.startsWith('-----BEGIN AGE ENCRYPTED FILE-----')) {
		const lines = asText.split(/\r?\n/)
		const inner = lines.slice(1, lines.indexOf('-----END AGE ENCRYPTED FILE-----')).join('')
		data = Buffer.from(inner, 'base64')
	}

	const identities = (Array.isArray(ageIdentities) ? ageIdentities : [ageIdentities])
		.map((s) => s.trim())
		.filter((s) => s.length > 0 && !s.startsWith('#'))
	if (identities.length === 0) throw new Error('No age identities available')

	const headerMarker = Buffer.from('\n--- ')
	const markerIdx = data.indexOf(headerMarker)
	if (markerIdx === -1) throw new Error('Invalid age header: missing "---" footer')
	const macLineEnd = data.indexOf(0x0a, markerIdx + 1)
	if (macLineEnd === -1) throw new Error('Invalid age header: missing newline after MAC')

	const headerUpToDash = data.subarray(0, markerIdx + 4) // includes "\n---"
	const macLine = data
		.subarray(markerIdx + 5, macLineEnd)
		.toString('utf8')
		.trim()
	const payload = data.subarray(macLineEnd + 1)

	const headerLines = data.subarray(0, markerIdx).toString('utf8').split('\n')
	if (headerLines[0] !== 'age-encryption.org/v1') {
		throw new Error(`Unsupported age version header: ${headerLines[0]}`)
	}

	const stanzas = []
	for (let i = 1; i < headerLines.length; i += 1) {
		const line = headerLines[i]
		if (!line.startsWith('-> ')) throw new Error(`Malformed age stanza line: ${line}`)
		const parts = line.slice(3).split(' ')
		const bodyLines = []
		while (i + 1 < headerLines.length && !headerLines[i + 1].startsWith('-> ')) {
			i += 1
			bodyLines.push(headerLines[i])
			if (headerLines[i].length < 64) break
		}
		stanzas.push({
			type: parts[0],
			args: parts.slice(1),
			body: decodeAgeBase64(bodyLines.join('')),
		})
	}

	let fileKey = null
	for (const idStr of identities) {
		const { hrp, bytes: privRaw } = decodeBech32AgeKey(idStr)
		if (hrp !== 'age-secret-key-' || privRaw.length !== 32) continue
		const privKey = createPrivateKey({
			key: Buffer.concat([X25519_PKCS8_PREFIX, privRaw]),
			format: 'der',
			type: 'pkcs8',
		})
		const pubDer = createPublicKey(privKey).export({ format: 'der', type: 'spki' })
		const ourPubRaw = pubDer.subarray(pubDer.length - 32)

		for (const stanza of stanzas) {
			if (stanza.type !== 'X25519' || stanza.args.length !== 1) continue
			const ephemRaw = decodeAgeBase64(stanza.args[0])
			if (ephemRaw.length !== 32) continue
			const ephemKey = createPublicKey({
				key: Buffer.concat([X25519_SPKI_PREFIX, ephemRaw]),
				format: 'der',
				type: 'spki',
			})
			const shared = diffieHellman({ privateKey: privKey, publicKey: ephemKey })
			if (shared.every((b) => b === 0)) continue
			const salt = Buffer.concat([ephemRaw, ourPubRaw])
			const wrapKey = Buffer.from(
				hkdfSync('sha256', shared, salt, Buffer.from('age-encryption.org/v1/X25519'), 32),
			)
			try {
				fileKey = chacha20Poly1305Decrypt(wrapKey, Buffer.alloc(12, 0), stanza.body)
				break
			} catch {
				// Not encrypted to this identity
			}
		}
		if (fileKey) break
	}

	if (!fileKey) {
		throw new Error('Failed to decrypt age file key with provided identity(ies)')
	}

	const hmacKey = Buffer.from(
		hkdfSync('sha256', fileKey, Buffer.alloc(0), Buffer.from('header'), 32),
	)
	const expectedMac = createHmac('sha256', hmacKey).update(headerUpToDash).digest()
	const actualMac = decodeAgeBase64(macLine)
	if (expectedMac.length !== actualMac.length || !expectedMac.equals(actualMac)) {
		throw new Error('Age header MAC verification failed')
	}

	if (payload.length < 16) throw new Error('Age payload missing STREAM nonce')
	const streamNonce = payload.subarray(0, 16)
	const streamKey = Buffer.from(
		hkdfSync('sha256', fileKey, streamNonce, Buffer.from('payload'), 32),
	)
	const encryptedChunks = payload.subarray(16)

	const CHUNK_CIPHER_SIZE = 64 * 1024 + 16
	const out = []
	let offset = 0
	let counter = 0n
	while (offset < encryptedChunks.length || (encryptedChunks.length === 0 && counter === 0n)) {
		const end = Math.min(offset + CHUNK_CIPHER_SIZE, encryptedChunks.length)
		const chunk = encryptedChunks.subarray(offset, end)
		const isLast = end >= encryptedChunks.length
		const nonce = Buffer.alloc(12, 0)
		nonce.writeBigUInt64BE(counter, 3)
		nonce[11] = isLast ? 1 : 0
		out.push(chacha20Poly1305Decrypt(streamKey, nonce, chunk))
		offset = end
		counter += 1n
		if (isLast) break
	}

	return Buffer.concat(out)
}

/** Decrypts Pluxel's `fs/services/vault` directory in memory and returns mapped secret entries. */
export async function readPluxelVaultSecrets(vaultDir, knownOwners, deployIdentity = '') {
	const keysPath = resolve(vaultDir, 'global/keys.age')
	const statePath = resolve(vaultDir, 'global/state.enc')
	const identityPath = resolve(vaultDir, 'security/identity.json')

	if (!existsSync(keysPath) && !existsSync(statePath)) {
		return { present: false, secrets: [], skippedRetired: [], unknownNamespaces: [] }
	}
	if (!existsSync(keysPath) || !existsSync(statePath)) {
		throw new Error(`Incomplete Pluxel vault under "${vaultDir}" (missing keys.age or state.enc)`)
	}

	const identities = []
	if (existsSync(identityPath)) {
		const idDoc = JSON.parse(await readFile(identityPath, 'utf8'))
		if (typeof idDoc?.vault?.hostIdentity === 'string') {
			identities.push(idDoc.vault.hostIdentity)
		}
	}
	for (const line of deployIdentity.split(/\r?\n/)) {
		const trimmed = line.trim()
		if (trimmed && !trimmed.startsWith('#')) identities.push(trimmed)
	}
	if (identities.length === 0) {
		throw new Error(
			`No Pluxel vault identity found in "${identityPath}" or PLUXEL_VAULT_DEPLOY_IDENTITY`,
		)
	}

	const dek = decryptAgeX25519(identities, await readFile(keysPath))
	const stateEnc = await readFile(statePath)
	if (stateEnc.length < 5 + 12 + 16 || stateEnc.subarray(0, 5).toString('utf8') !== 'PVLT2') {
		throw new Error('Invalid Pluxel vault state.enc format (expected PVLT2)')
	}
	const nonce = stateEnc.subarray(5, 17)
	const ct = stateEnc.subarray(17, stateEnc.length - 16)
	const tag = stateEnc.subarray(stateEnc.length - 16)
	const decipher = createDecipheriv('aes-256-gcm', dek, nonce)
	decipher.setAuthTag(tag)
	const snapshot = JSON.parse(
		Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8'),
	)
	if (snapshot?.kind !== 'pluxel.vault.snapshot' || snapshot?.version !== 2) {
		throw new Error(`Unsupported Pluxel vault snapshot version: ${String(snapshot?.version)}`)
	}

	// Build lookup map: `plugin-<sha256>` -> ownerId
	const hashToOwner = new Map()
	for (const owner of knownOwners) {
		const key = computePluxelVaultNamespaceKey(owner.address)
		hashToOwner.set(key, owner.ownerId)
	}

	const secrets = []
	const skippedRetired = []
	const unknownNamespaces = []

	for (const [ns, nsData] of Object.entries(snapshot.namespaces ?? {})) {
		const kv = nsData?.kv ?? {}
		const keys = Object.keys(kv)
		if (keys.length === 0) continue

		const tildeIdx = ns.indexOf('~')
		const baseNs = tildeIdx === -1 ? ns : ns.slice(0, tildeIdx)
		const subNs = tildeIdx === -1 ? null : decodeURIComponent(ns.slice(tildeIdx + 1))
		const ownerId = hashToOwner.get(baseNs)

		if (!ownerId) {
			// Check well-known named namespaces like `forum-storage`
			if (ns === 'forum-storage' || subNs === 'forum-storage') {
				secrets.push({
					namespace: ns,
					subNamespace: subNs ?? 'forum-storage',
					ownerId: 'package:@pluxum/attachments::ForumStoragePlugin',
					entries: kv,
				})
			} else {
				unknownNamespaces.push({ namespace: ns, keys })
			}
			continue
		}

		secrets.push({ namespace: ns, subNamespace: subNs, ownerId, entries: kv })
	}

	return { present: true, secrets, skippedRetired, unknownNamespaces }
}

// ---------------------------------------------------------------------------
// Schema structure introspection & diffing
// ---------------------------------------------------------------------------

function normalizeDef(def, schemaNames) {
	let out = String(def ?? '')
	for (const schema of schemaNames) {
		if (!schema) continue
		out = out.replaceAll(`${quoteIdent(schema)}.`, '<SCHEMA>.')
		out = out.replaceAll(`${schema}.`, '<SCHEMA>.')
	}
	return out
}

export async function introspectSchemaStructure(executor, schemaName, options = {}) {
	const ignoreOutboxTriggers = options.ignoreOutboxTriggers === true
	const schemaNamesToNormalize = [schemaName, ...(options.extraNormalizeSchemas ?? [])]

	const tablesRes = await executor.query(
		`SELECT c.relname AS name, c.relkind AS kind
		 FROM pg_class c
		 JOIN pg_namespace n ON n.oid = c.relnamespace
		 WHERE n.nspname = $1 AND c.relkind IN ('r', 'p')
		 ORDER BY c.relname`,
		[schemaName],
	)

	const colsRes = await executor.query(
		`SELECT c.relname AS table_name,
		        a.attname AS col_name,
		        format_type(a.atttypid, a.atttypmod) AS data_type,
		        a.attnotnull AS not_null,
		        pg_get_expr(ad.adbin, ad.adrelid) AS default_expr,
		        a.attidentity AS identity_mode,
		        a.attgenerated AS generated_mode
		 FROM pg_class c
		 JOIN pg_namespace n ON n.oid = c.relnamespace
		 JOIN pg_attribute a ON a.attrelid = c.oid
		 LEFT JOIN pg_attrdef ad ON ad.adrelid = c.oid AND ad.adnum = a.attnum
		 WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped
		 ORDER BY c.relname, a.attname`,
		[schemaName],
	)

	const consRes = await executor.query(
		`SELECT t.relname AS table_name,
		        con.conname AS name,
		        con.contype AS contype,
		        pg_get_constraintdef(con.oid, true) AS condef
		 FROM pg_constraint con
		 JOIN pg_class t ON t.oid = con.conrelid
		 JOIN pg_namespace n ON n.oid = con.connamespace
		 WHERE n.nspname = $1
		 ORDER BY t.relname, con.conname`,
		[schemaName],
	)

	const idxRes = await executor.query(
		`SELECT t.relname AS table_name,
		        i.relname AS name,
		        pg_get_indexdef(ix.indexrelid, 0, true) AS indexdef
		 FROM pg_index ix
		 JOIN pg_class i ON i.oid = ix.indexrelid
		 JOIN pg_class t ON t.oid = ix.indrelid
		 JOIN pg_namespace n ON n.oid = i.relnamespace
		 WHERE n.nspname = $1
		 ORDER BY t.relname, i.relname`,
		[schemaName],
	)

	const seqRes = await executor.query(
		`SELECT c.relname AS name,
		        format_type(s.seqtypid, -1) AS data_type,
		        s.seqstart::text AS start_val,
		        s.seqincrement::text AS inc_val,
		        s.seqmin::text AS min_val,
		        s.seqmax::text AS max_val,
		        s.seqcache::text AS cache_val,
		        s.seqcycle AS cycle
		 FROM pg_sequence s
		 JOIN pg_class c ON c.oid = s.seqrelid
		 JOIN pg_namespace n ON n.oid = c.relnamespace
		 WHERE n.nspname = $1
		 ORDER BY c.relname`,
		[schemaName],
	)

	const trigRes = await executor.query(
		`SELECT c.relname AS table_name,
		        tr.tgname AS name,
		        pg_get_triggerdef(tr.oid, true) AS trigdef
		 FROM pg_trigger tr
		 JOIN pg_class c ON c.oid = tr.tgrelid
		 JOIN pg_namespace n ON n.oid = c.relnamespace
		 WHERE n.nspname = $1 AND NOT tr.tgisinternal
		 ORDER BY c.relname, tr.tgname`,
		[schemaName],
	)

	const fnRes = await executor.query(
		`SELECT p.proname AS name,
		        pg_get_function_identity_arguments(p.oid) AS args,
		        format_type(p.prorettype, -1) AS ret_type
		 FROM pg_proc p
		 JOIN pg_namespace n ON n.oid = p.pronamespace
		 WHERE n.nspname = $1
		 ORDER BY p.proname, args`,
		[schemaName],
	)

	const typesRes = await executor.query(
		`SELECT t.typname AS name,
		        t.typtype AS typtype,
		        COALESCE(
		          (SELECT json_agg(e.enumlabel ORDER BY e.enumsortorder)
		           FROM pg_enum e WHERE e.enumtypid = t.oid),
		          '[]'::json
		        ) AS enum_labels
		 FROM pg_type t
		 JOIN pg_namespace n ON n.oid = t.typnamespace
		 LEFT JOIN pg_class c ON c.oid = t.typrelid
		 WHERE n.nspname = $1
		   AND t.typtype IN ('e', 'd', 'c')
		   AND (c.oid IS NULL OR c.relkind NOT IN ('r', 'p', 'S'))
		 ORDER BY t.typname`,
		[schemaName],
	)

	return {
		tables: tablesRes.rows.map((r) => `${r.name}:${r.kind}`),
		columns: colsRes.rows.map((r) => ({
			key: `${r.table_name}.${r.col_name}`,
			dataType: r.data_type,
			notNull: Boolean(r.not_null),
			defaultExpr:
				r.default_expr === null ? null : normalizeDef(r.default_expr, schemaNamesToNormalize),
			identity: String(r.identity_mode ?? ''),
			generated: String(r.generated_mode ?? ''),
		})),
		constraints: consRes.rows.map((r) => ({
			key: `${r.table_name}.${r.name}`,
			contype: String(r.contype),
			def: normalizeDef(r.condef, schemaNamesToNormalize),
		})),
		indexes: idxRes.rows.map((r) => ({
			key: `${r.table_name}.${r.name}`,
			def: normalizeDef(r.indexdef, schemaNamesToNormalize),
		})),
		sequences: seqRes.rows.map((r) => ({
			key: String(r.name),
			dataType: r.data_type,
			startVal: r.start_val,
			incVal: r.inc_val,
			minVal: r.min_val,
			maxVal: r.max_val,
			cacheVal: r.cache_val,
			cycle: Boolean(r.cycle),
		})),
		triggers: trigRes.rows
			.filter((r) => !(ignoreOutboxTriggers && String(r.name).startsWith('pluxel_outbox_')))
			.map((r) => ({
				key: `${r.table_name}.${r.name}`,
				def: normalizeDef(r.trigdef, schemaNamesToNormalize),
			})),
		functions: fnRes.rows.map((r) => ({
			key: `${r.name}(${r.args})`,
			retType: r.ret_type,
		})),
		types: typesRes.rows.map((r) => ({
			key: String(r.name),
			typtype: String(r.typtype),
			enumLabels: JSON.stringify(r.enum_labels),
		})),
	}
}

function diffNamedList(category, actualList, expectedList, formatItem = JSON.stringify) {
	const diffs = []
	const actualMap = new Map(
		actualList.map((item) => [typeof item === 'string' ? item : item.key, item]),
	)
	const expectedMap = new Map(
		expectedList.map((item) => [typeof item === 'string' ? item : item.key, item]),
	)

	for (const [key, expectedVal] of expectedMap.entries()) {
		if (!actualMap.has(key)) {
			diffs.push(`- [missing ${category}] ${key} (expected: ${formatItem(expectedVal)})`)
		} else {
			const actualVal = actualMap.get(key)
			if (JSON.stringify(actualVal) !== JSON.stringify(expectedVal)) {
				diffs.push(
					`~ [mismatch ${category}] ${key}\n    actual:   ${formatItem(actualVal)}\n    expected: ${formatItem(expectedVal)}`,
				)
			}
		}
	}
	for (const [key, actualVal] of actualMap.entries()) {
		if (!expectedMap.has(key)) {
			diffs.push(`+ [extra ${category}] ${key} (actual: ${formatItem(actualVal)})`)
		}
	}
	return diffs
}

export function diffSchemaStructures(actual, expected) {
	return [
		...diffNamedList('table', actual.tables, expected.tables, (x) => String(x)),
		...diffNamedList('column', actual.columns, expected.columns),
		...diffNamedList('constraint', actual.constraints, expected.constraints),
		...diffNamedList('index', actual.indexes, expected.indexes),
		...diffNamedList('sequence', actual.sequences, expected.sequences),
		...diffNamedList('trigger', actual.triggers, expected.triggers),
		...diffNamedList('function', actual.functions, expected.functions),
		...diffNamedList('type', actual.types, expected.types),
	]
}

// ---------------------------------------------------------------------------
// Config transformation & Auth env bootstrap merge
// ---------------------------------------------------------------------------

function readAuthEnvDefaults(env) {
	const publicOrigin = env.FORUM_PUBLIC_ORIGIN?.trim() || env.FORUM_WEB_PUBLIC_ORIGIN?.trim()
	const issuer = env.FORUM_OIDC_ISSUER?.trim() || undefined
	const clientId = env.FORUM_OIDC_CLIENT_ID?.trim() || undefined
	const buttonLabel = env.FORUM_OIDC_BUTTON_LABEL?.trim() || undefined
	const providerLogoutRaw = env.FORUM_OIDC_PROVIDER_LOGOUT?.trim()
	const adminSubjectsRaw = env.FORUM_ADMIN_SUBJECTS?.trim()
	const testLoginTokenSha256 = env.FORUM_TEST_LOGIN_TOKEN_SHA256?.trim() || undefined

	const out = {}
	if (publicOrigin) out.publicOrigin = publicOrigin
	if (issuer && clientId) {
		out.oidc = {
			issuer,
			clientId,
			...(providerLogoutRaw === 'true' ? { providerLogout: true } : {}),
			...(buttonLabel ? { buttonLabel } : {}),
		}
	}
	if (adminSubjectsRaw) {
		out.adminSubjects = adminSubjectsRaw
			.split(',')
			.map((s) => s.trim())
			.filter(Boolean)
	}
	if (testLoginTokenSha256) out.testLoginTokenSha256 = testLoginTokenSha256
	return out
}

function normalizeMigratedStorageBucket(bucket) {
	if (!bucket || typeof bucket !== 'object' || typeof bucket.id !== 'string' || !bucket.backend) {
		throw new TypeError('Invalid legacy S3 bucket configuration entry')
	}
	const backend = bucket.backend
	if (backend.type === 'local') {
		return {
			id: bucket.id,
			backend: {
				type: 'local',
				rootDir:
					typeof backend.rootDir === 'string' && backend.rootDir ? backend.rootDir : '.pluxel/s3',
				...(typeof backend.bucketName === 'string' && backend.bucketName
					? { bucketName: backend.bucketName }
					: {}),
				syncWrites: typeof backend.syncWrites === 'boolean' ? backend.syncWrites : true,
			},
		}
	}
	if (backend.type === 'remote') {
		return {
			id: bucket.id,
			backend: {
				type: 'remote',
				endpoint: backend.endpoint,
				region: typeof backend.region === 'string' && backend.region ? backend.region : 'auto',
				credentials: structuredClone(backend.credentials ?? { type: 'anonymous' }),
				...(backend.requestSizeInBytes !== undefined
					? { requestSizeInBytes: backend.requestSizeInBytes }
					: {}),
				...(backend.requestAbortTimeout !== undefined
					? { requestAbortTimeout: backend.requestAbortTimeout }
					: {}),
				...(backend.minPartSize !== undefined ? { minPartSize: backend.minPartSize } : {}),
			},
		}
	}
	throw new TypeError(`Unsupported legacy S3 backend type: ${String(backend.type)}`)
}

export function migrateVaultSecrets(vaultResult, discovered) {
	const migratedSecrets = []
	const retiredSecrets = []
	const skippedSecrets = []

	for (const group of vaultResult.secrets ?? []) {
		if (LEGACY_STORAGE_OWNER_IDS.has(group.ownerId)) {
			for (const [rawKey, rawVal] of Object.entries(group.entries ?? {})) {
				const secretKey = group.subNamespace ? `${group.subNamespace}:${rawKey}` : rawKey
				const plaintext = typeof rawVal === 'string' ? rawVal : JSON.stringify(rawVal)
				migratedSecrets.push({ pluginId: 'storage', secretKey, plaintext })
			}
			continue
		}

		const mapping = mapPluxelIdentity(group.ownerId, discovered)
		if (mapping.action === 'retire') {
			retiredSecrets.push({
				ownerId: group.ownerId,
				reason: mapping.reason,
				keys: Object.keys(group.entries ?? {}),
			})
			continue
		}
		if (mapping.action !== 'migrate') {
			skippedSecrets.push({
				ownerId: group.ownerId,
				action: mapping.action,
				keys: Object.keys(group.entries ?? {}),
			})
			continue
		}
		for (const [secretKey, rawVal] of Object.entries(group.entries ?? {})) {
			const plaintext = typeof rawVal === 'string' ? rawVal : JSON.stringify(rawVal)
			migratedSecrets.push({ pluginId: mapping.pluginId, secretKey, plaintext })
		}
	}

	return { migratedSecrets, retiredSecrets, skippedSecrets }
}

export function buildMigratedConfigs(rawPluginConfigs, discovered, env = process.env) {
	const configs = new Map()
	const warnings = []
	const retiredConfigs = []
	const unknownConfigs = []
	let savedStorageConfig = null
	let hasLegacyStoragePlugin = false

	for (const item of rawPluginConfigs) {
		const ownerId = formatOwnerAddress(item?.owner)
		if (!ownerId) continue
		const mapping = mapPluxelIdentity(ownerId, discovered)
		const value =
			item?.config && typeof item.config === 'object' ? structuredClone(item.config) : {}

		if (LEGACY_STORAGE_OWNER_IDS.has(ownerId)) {
			hasLegacyStoragePlugin = true
			savedStorageConfig = { ...savedStorageConfig, ...value }
			retiredConfigs.push({ ownerId, reason: mapping.reason, keys: Object.keys(value) })
			continue
		}
		if (mapping.action === 'retire') {
			retiredConfigs.push({ ownerId, reason: mapping.reason, keys: Object.keys(value) })
			continue
		}
		if (mapping.action === 'unknown') {
			unknownConfigs.push({ ownerId, keys: Object.keys(value) })
			continue
		}
		if (mapping.action === 'merge') {
			const current = configs.get(mapping.mergeTarget) ?? {}
			if (mapping.configKey) {
				current[mapping.configKey] = { ...value, ...current[mapping.configKey] }
			} else {
				Object.assign(current, value)
			}
			configs.set(mapping.mergeTarget, current)
			continue
		}
		if (mapping.action === 'migrate') {
			const current = configs.get(mapping.pluginId) ?? {}
			configs.set(mapping.pluginId, { ...current, ...value })
		}
	}

	// Merge auth deployment env defaults (Pluxel saved-first mode: env provides defaults, saved config overrides)
	const authEnv = readAuthEnvDefaults(env)
	if (configs.has('auth') || Object.keys(authEnv).length > 0) {
		const savedAuth = configs.get('auth') ?? {}
		const mergedAuth = { ...authEnv, ...savedAuth }
		if (authEnv.oidc || savedAuth.oidc) {
			mergedAuth.oidc = { ...authEnv.oidc, ...savedAuth.oidc }
			if (!mergedAuth.oidc.issuer || !mergedAuth.oidc.clientId) {
				warnings.push(
					'auth.oidc in config.json is partial (missing issuer/clientId because FORUM_OIDC_ISSUER / FORUM_OIDC_CLIENT_ID were not provided in env); omitting incomplete oidc block so auth boots with accounts. Re-run with FORUM_OIDC_* env or configure OIDC in /admin.',
				)
				delete mergedAuth.oidc
			}
		}
		if (Object.keys(mergedAuth).length > 0) {
			configs.set('auth', mergedAuth)
		} else {
			configs.delete('auth')
		}
	}

	// Fill mail.siteUrl from FORUM_PUBLIC_ORIGIN if missing
	const publicOrigin = env.FORUM_PUBLIC_ORIGIN?.trim() || env.FORUM_WEB_PUBLIC_ORIGIN?.trim()
	if (configs.has('mail') && publicOrigin) {
		const mailCfg = configs.get('mail')
		if (!mailCfg.siteUrl) {
			mailCfg.siteUrl = new URL(publicOrigin).origin
		}
	}

	// Migrate legacy S3 / ForumStoragePlugin config (saved config wins over S3_BUCKETS env, matching saved-first)
	let envS3Buckets = null
	const rawS3Buckets = env.S3_BUCKETS?.trim()
	if (rawS3Buckets) {
		let parsed
		try {
			parsed = JSON.parse(rawS3Buckets)
		} catch (cause) {
			throw new TypeError('S3_BUCKETS must be valid JSON', { cause })
		}
		if (!Array.isArray(parsed) || parsed.length === 0) {
			throw new TypeError('S3_BUCKETS must be a non-empty JSON array')
		}
		envS3Buckets = parsed
	}

	const savedBuckets =
		Array.isArray(savedStorageConfig?.buckets) && savedStorageConfig.buckets.length > 0
			? savedStorageConfig.buckets
			: null
	const rawBuckets =
		savedBuckets ??
		envS3Buckets ??
		(hasLegacyStoragePlugin || configs.has('attachments')
			? [structuredClone(DEFAULT_PLUXEL_LOCAL_BUCKET)]
			: null)

	if (rawBuckets) {
		const normalizedBuckets = rawBuckets.map(normalizeMigratedStorageBucket)
		const attachmentsCfg = configs.get('attachments')
		const activeBucketId =
			typeof attachmentsCfg?.bucketId === 'string' && attachmentsCfg.bucketId
				? attachmentsCfg.bucketId
				: 'default'
		if (!normalizedBuckets.some((bucket) => bucket.id === activeBucketId)) {
			warnings.push(
				`attachments.bucketId "${activeBucketId}" was not found in migrated storage buckets [${normalizedBuckets.map((b) => b.id).join(', ')}]`,
			)
		}
		configs.set('storage', {
			buckets: normalizedBuckets,
			activeBucketId,
			legacyObjectCompat: true,
			source: 'pluxel-cutover',
		})
	}

	return { configs, warnings, retiredConfigs, unknownConfigs }
}

// ---------------------------------------------------------------------------
// Database backup helper
// ---------------------------------------------------------------------------

function formatBackupCommand(dbUrl, backupFile, pgContainer) {
	const parsed = new URL(dbUrl)
	const user = decodeURIComponent(parsed.username || 'pluxum')
	const dbName = parsed.pathname.replace(/^\//, '')
	if (pgContainer) {
		return `docker exec ${pgContainer} pg_dump -U ${user} -d ${dbName} --format=custom > ${backupFile}`
	}
	return `pg_dump --format=custom --file=${backupFile} "${parsed.origin}/${dbName}"`
}

async function runBackup(dbUrl, backupFile, pgContainer) {
	const parsed = new URL(dbUrl)
	const user = decodeURIComponent(parsed.username || 'pluxum')
	const password = decodeURIComponent(parsed.password || '')
	const dbName = parsed.pathname.replace(/^\//, '')

	await mkdir(resolve(backupFile, '..'), { recursive: true })
	const hasLocalPgDump = existsSync('/usr/bin/pg_dump') || existsSync('/usr/local/bin/pg_dump')
	const safeUrl = new URL(parsed)
	safeUrl.password = ''
	const out = createWriteStream(backupFile, { flags: 'wx', mode: 0o600 })
	const proc = hasLocalPgDump
		? spawn('pg_dump', ['--format=custom', safeUrl.href], {
				env: { ...process.env, PGPASSWORD: password },
				stdio: ['ignore', 'pipe', 'inherit'],
			})
		: spawn(
				'docker',
				['exec', pgContainer, 'pg_dump', '-U', user, '-d', dbName, '--format=custom'],
				{
					stdio: ['ignore', 'pipe', 'inherit'],
				},
			)
	await Promise.all([
		pipeline(proc.stdout, out),
		new Promise((resolveDone, rejectDone) => {
			proc.on('error', rejectDone)
			proc.on('close', (code) => {
				if (code === 0) resolveDone()
				else rejectDone(new Error(`pg_dump exited with code ${code}`))
			})
		}),
	])
}

// ---------------------------------------------------------------------------
// Main cutover workflow
// ---------------------------------------------------------------------------

function printUsage() {
	console.log(`Usage: node scripts/cutover-from-pluxel.mjs [options]

Options:
  --database-url <url>      Target PostgreSQL URL (default: process.env.DATABASE_URL)
  --pluxel-data <dir>       Pluxel data dir (default: host/web/.pluxel)
  --keyring <file>          Target X25519 keyring file (default: PLUXUM_SECRET_KEY_FILE or apps/web/.pluxum-data/secret-keyring.json)
  --repo-root <dir>         Repo root for discovering plugins/* (default: ..)
  --backup <file>           Run pg_dump custom backup to <file> before cutover
  --pg-container <name>     Docker container for pg_dump fallback (default: PG_CONTAINER or pluxum-postgres)
  --dry-run                 Read-only verification & plan output (writes nothing)
  --i-mean-production       Required when running without --dry-run on database "pluxum"
  --skip-role-drop          Required for production rollback; keep roles (still runs REASSIGN OWNED + DROP OWNED)
  --allow-unknown-schemas   Warn instead of failing on unmapped pluxel_package_* schemas
  --help                    Show this help`)
}

async function ensureSystemTablesSql(exec) {
	await exec(`CREATE SCHEMA IF NOT EXISTS "pluxum"`)
	await exec(`
		CREATE TABLE IF NOT EXISTS "pluxum"."plugins" (
			"id" text PRIMARY KEY NOT NULL,
			"version" text NOT NULL,
			"source" text NOT NULL,
			"enabled" boolean DEFAULT true NOT NULL,
			"status" text DEFAULT 'registered' NOT NULL,
			"error" text,
			"updated_at" timestamp with time zone DEFAULT now() NOT NULL
		)
	`)
	await exec(`
		CREATE TABLE IF NOT EXISTS "pluxum"."plugin_versions" (
			"plugin_id" text NOT NULL,
			"version" text NOT NULL,
			"integrity" text,
			"manifest" jsonb NOT NULL,
			"installed_at" timestamp with time zone DEFAULT now() NOT NULL,
			"active" boolean DEFAULT false NOT NULL,
			PRIMARY KEY ("plugin_id", "version")
		)
	`)
	await exec(`
		CREATE TABLE IF NOT EXISTS "pluxum"."config" (
			"plugin_id" text PRIMARY KEY NOT NULL,
			"value" jsonb DEFAULT '{}'::jsonb NOT NULL,
			"revision" integer DEFAULT 1 NOT NULL,
			"updated_at" timestamp with time zone DEFAULT now() NOT NULL
		)
	`)
	await exec(`
		CREATE TABLE IF NOT EXISTS "pluxum"."secrets" (
			"plugin_id" text NOT NULL,
			"secret_key" text NOT NULL,
			"jwe" text NOT NULL,
			"kid" text NOT NULL,
			"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
			PRIMARY KEY ("plugin_id", "secret_key")
		)
	`)
	await exec(`
		CREATE TABLE IF NOT EXISTS "pluxum"."migrations" (
			"plugin_id" text NOT NULL,
			"filename" text NOT NULL,
			"sha256" text NOT NULL,
			"applied_at" timestamp with time zone DEFAULT now() NOT NULL,
			PRIMARY KEY ("plugin_id", "filename")
		)
	`)
	await exec(`
		CREATE TABLE IF NOT EXISTS "pluxum"."audit_log" (
			"id" uuid PRIMARY KEY NOT NULL,
			"actor_id" text,
			"action" text NOT NULL,
			"target_type" text NOT NULL,
			"target_id" text NOT NULL,
			"detail" jsonb,
			"created_at" timestamp with time zone DEFAULT now() NOT NULL
		)
	`)
}

function resolveArchiveName(baseName, existingSchemas) {
	if (!existingSchemas.has(baseName)) return baseName
	const suffix = new Date()
		.toISOString()
		.replaceAll(/[-:T.Z]/g, '')
		.slice(0, 14)
	return `${baseName}_${suffix}`
}

function printSmokeChecksAndRollback(backupPath, dbUrl, pgContainer) {
	console.log('\n=== Post-Cutover Smoke Checks (§14.3 step 6) ===')
	console.log(
		'  1. Boot single-process server (`apps/web`): verify `/api/forum/ping`, `/api/forum/meta`, `GET /`',
	)
	console.log(
		'  2. Open a real thread page (`/c/.../t/<number>`) and verify categories/thread/post counts match pre-cutover',
	)
	console.log(
		'  3. Verify authentication: OIDC login (`/api/forum/auth/...`) and email/password login (`/api/forum/accounts/...`)',
	)
	console.log('  4. Verify posting a reply / creating a thread (write path + search indexing)')
	console.log('  5. Verify attachment & avatar URLs (`/api/forum/ext/forum-attachments/...`)')
	console.log(
		'  6. Verify ActivityPub (`/.well-known/webfinger`, `/nodeinfo/2.0`, `/ap/...`), push, and mail',
	)
	console.log(
		'  7. Check `/api/forum/admin/plugins` as an admin: confirm zero failed plugins among migrated plugins',
	)

	console.log('\n=== Rollback Recipe ===')
	console.log('  1. Stop the new v2 `pluxum` single-process service.')
	const parsed = new URL(dbUrl)
	const dbName = parsed.pathname.replace(/^\//, '')
	const user = decodeURIComponent(parsed.username || 'pluxum')
	const restoreDb = `${dbName}_restore`
	const restoreCmd = pgContainer
		? `docker exec -i ${pgContainer} pg_restore -U ${user} -d ${restoreDb} --exit-on-error < ${backupPath}`
		: `pg_restore --exit-on-error --dbname=${restoreDb} ${backupPath}`
	console.log(
		`  2. Verify the pre-cutover dump and original roles. Create an EMPTY database ${restoreDb} on the same cluster, then restore:`,
	)
	console.log(`     ${restoreCmd}`)
	console.log(
		'  3. Validate the restored database and point v1 at it before starting the previous Pluxel services (`app` and `web-public`).',
	)
	console.log('  4. Keep the backup and old `.pluxel` data directory for at least 7 days.')
}

async function main() {
	const { values } = parseArgs({
		options: {
			'database-url': { type: 'string' },
			'pluxel-data': { type: 'string', default: 'host/web/.pluxel' },
			keyring: { type: 'string' },
			'repo-root': { type: 'string', default: defaultRepoRoot },
			backup: { type: 'string' },
			'pg-container': { type: 'string' },
			'dry-run': { type: 'boolean', default: false },
			'i-mean-production': { type: 'boolean', default: false },
			'skip-role-drop': { type: 'boolean', default: false },
			'allow-unknown-schemas': { type: 'boolean', default: false },
			help: { type: 'boolean', default: false },
		},
	})

	if (values.help) {
		printUsage()
		return
	}

	const dryRun = values['dry-run']
	const repoRoot = resolve(values['repo-root'])
	const dbUrl = values['database-url']?.trim() || process.env.DATABASE_URL?.trim()
	if (!dbUrl) {
		throw new Error('Missing --database-url or DATABASE_URL environment variable')
	}

	const pluxelDataDir = resolve(repoRoot, values['pluxel-data'])
	const defaultKeyringDir =
		process.env.PLUXUM_DATA_DIR?.trim() || resolve(repoRoot, 'apps/web/.pluxum-data')
	const keyringPath = resolve(
		values.keyring?.trim() ||
			process.env.PLUXUM_SECRET_KEY_FILE?.trim() ||
			resolve(defaultKeyringDir, 'secret-keyring.json'),
	)
	const pgContainer =
		values['pg-container']?.trim() || process.env.PG_CONTAINER?.trim() || 'pluxum-postgres'
	const backupSampleFile = values.backup
		? resolve(values.backup)
		: resolve(repoRoot, `pluxum-pre-cutover-${new Date().toISOString().slice(0, 10)}.dump`)

	const requireFromRuntime = createRequire(resolve(repoRoot, 'packages/runtime/package.json'))
	const pgModule = await import(pathToFileURL(requireFromRuntime.resolve('pg')).href)
	const PgClient = pgModule.default?.Client ?? pgModule.Client
	const jose = await import(pathToFileURL(requireFromRuntime.resolve('jose')).href)

	const generateSecretKeyPair = async (kid) => {
		const { publicKey, privateKey } = await jose.generateKeyPair('ECDH-ES+A256KW', {
			crv: 'X25519',
			extractable: true,
		})
		const publicJwk = await jose.exportJWK(publicKey)
		const privateJwk = await jose.exportJWK(privateKey)
		publicJwk.kid = kid
		privateJwk.kid = kid
		return { kid, publicJwk, privateJwk }
	}
	const loadOrCreateKeyring = async (filePath, writeIfMissing) => {
		if (existsSync(filePath)) {
			const parsed = JSON.parse(await readFile(filePath, 'utf8'))
			if (!parsed?.currentKid || !parsed?.keys?.[parsed.currentKid]) {
				throw new TypeError(`Invalid keyring JSON in "${filePath}"`)
			}
			return parsed
		}
		const initial = await generateSecretKeyPair('k1')
		const keyring = { currentKid: 'k1', keys: { k1: initial } }
		if (writeIfMissing) {
			await mkdir(resolve(filePath, '..'), { recursive: true })
			const tmpPath = `${filePath}.${process.pid}.tmp`
			await writeFile(tmpPath, `${JSON.stringify(keyring, null, 2)}\n`, { mode: 0o600 })
			await rename(tmpPath, filePath)
			await chmod(filePath, 0o600).catch(() => {})
		}
		return keyring
	}
	const encryptSecret = async (publicJwk, kid, scope, plaintext) => {
		const publicKey = await jose.importJWK(publicJwk, 'ECDH-ES+A256KW')
		const payload = new TextEncoder().encode(plaintext)
		return new jose.CompactEncrypt(payload)
			.setProtectedHeader({
				alg: 'ECDH-ES+A256KW',
				enc: 'A256GCM',
				kid,
				pluginId: scope.pluginId,
				secretKey: scope.secretKey,
			})
			.encrypt(publicKey)
	}

	const prefix = dryRun ? '[dry-run] ' : ''
	console.log(`${prefix}Pluxum cutover from Pluxel`)
	console.log(`  repoRoot:   ${repoRoot}`)
	console.log(`  pluxelData: ${pluxelDataDir}`)
	console.log(`  keyring:    ${keyringPath}`)

	// 1. Discover v2 plugins in checkout
	const discovered = await discoverPlugins(repoRoot)
	console.log(
		`\n[1/5] Discovered ${discovered.byId.size} migrated plugin ID(s) in checkout: ${[...discovered.byId.keys()].toSorted((a, b) => a.localeCompare(b)).join(', ')}`,
	)

	// 2. Connect to PostgreSQL (read-only first for safety check + inspection)
	const client = new PgClient({ connectionString: dbUrl })
	await client.connect()

	try {
		const dbRes = await client.query('SELECT current_database() AS db, current_user AS usr')
		const currentDb = String(dbRes.rows[0]?.db ?? '')
		const currentUser = String(dbRes.rows[0]?.usr ?? '')
		console.log(`  database:   ${currentDb} (user: ${currentUser})`)

		if (currentDb === 'pluxum' && !values['i-mean-production']) {
			if (dryRun) {
				console.log(
					`${prefix}NOTE: target database is "pluxum"; live execution requires --i-mean-production.`,
				)
			} else {
				throw new Error(
					'Refusing to mutate database "pluxum" without --i-mean-production. Pass --dry-run to inspect safely.',
				)
			}
		}

		const liveProduction = currentDb === 'pluxum' && !dryRun
		if (liveProduction && !values['skip-role-drop']) {
			throw new Error(
				'Production requires --skip-role-drop: pg_dump does not back up cluster roles. Retire them after the rollback window.',
			)
		}
		if (liveProduction && !values.backup) throw new Error('Production cutover requires --backup')

		// Backup command & optional execution
		const backupCmd = formatBackupCommand(
			dbUrl,
			backupSampleFile,
			existsSync('/usr/bin/pg_dump') ? null : pgContainer,
		)
		console.log(`\n[2/5] Backup prerequisite:`)
		console.log(`  Expected command: ${backupCmd}`)
		if (values.backup) {
			if (dryRun) {
				console.log(`  ${prefix}Would execute backup to ${backupSampleFile}`)
			} else {
				console.log(`  Running pg_dump backup to ${backupSampleFile}...`)
				await runBackup(dbUrl, backupSampleFile, pgContainer)
				console.log(`  Backup complete: ${backupSampleFile}`)
			}
		}

		// Inspect existing schemas, instances, triggers, roles
		const nsRes = await client.query(
			`SELECT nspname FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname <> 'information_schema' ORDER BY nspname`,
		)
		const existingSchemas = new Set(nsRes.rows.map((r) => String(r.nspname)))
		if (!existingSchemas.has('pluxel_system')) {
			throw new Error(
				'Schema "pluxel_system" not found; database does not appear to be a Pluxel database',
			)
		}

		const instancesRes = await client.query(
			`SELECT instance_id, owner_id, lineage, physical_schema, physical_role, state
			 FROM pluxel_system.database_instances
			 ORDER BY owner_id, physical_schema`,
		)
		const activeInstances = instancesRes.rows.filter((r) => r.state === 'active')

		// Only touch roles owned by active plugin instances, never arbitrary cluster roles.
		const rolesRes = await client.query(
			`SELECT r.rolname FROM pg_roles r
			 JOIN pluxel_system.database_instances i ON i.physical_role = r.rolname
			 WHERE i.state = 'active' AND starts_with(i.physical_schema, 'pluxel_package_')
			   AND r.rolname = i.physical_schema || '_r' AND NOT r.rolsuper ORDER BY r.rolname`,
		)
		const pluxelRoles = rolesRes.rows.map((r) => String(r.rolname))

		const roleDepsRes = await client.query(
			`SELECT r.rolname, array_agg(DISTINCT db.datname::text ORDER BY db.datname::text) AS other_dbs
			 FROM pg_shdepend d
			 JOIN pg_roles r ON r.oid = d.refobjid
			 JOIN pg_database db ON db.oid = d.dbid
			 WHERE r.rolname LIKE 'pluxel_%'
			   AND db.datname <> current_database()
			 GROUP BY r.rolname`,
		)
		const otherDbRoleDeps = new Map(
			roleDepsRes.rows.map((r) => [
				String(r.rolname),
				Array.isArray(r.other_dbs) ? r.other_dbs.map(String) : [String(r.other_dbs)],
			]),
		)

		const triggersRes = await client.query(
			`SELECT DISTINCT event_object_schema AS schema_name, event_object_table AS table_name, trigger_name
			 FROM information_schema.triggers
			 WHERE starts_with(trigger_name, 'pluxel_outbox_')
			   AND event_object_schema IN (
			     SELECT physical_schema FROM pluxel_system.database_instances WHERE state = 'active'
			   )
			 ORDER BY event_object_schema, event_object_table, trigger_name`,
		)

		// Plan schema actions
		const renamePlan = []
		const archivePlan = []
		const unmigratedSchemas = []
		const unknownSchemas = []
		const plannedArchiveNames = new Set(existingSchemas)

		for (const row of activeInstances) {
			const ownerId = String(row.owner_id)
			const physicalSchema = String(row.physical_schema)
			if (!existingSchemas.has(physicalSchema)) continue
			const mapping = mapPluxelIdentity(ownerId, discovered)

			if (mapping.action === 'migrate') {
				if (existingSchemas.has(mapping.targetSchema)) {
					throw new Error(`Target schema "${mapping.targetSchema}" already exists in database`)
				}
				renamePlan.push({
					ownerId,
					fromSchema: physicalSchema,
					toSchema: mapping.targetSchema,
					pluginId: mapping.pluginId,
					migratedInCheckout: mapping.migratedInCheckout,
					baseline: mapping.baseline,
				})
				if (!mapping.migratedInCheckout) {
					unmigratedSchemas.push({
						pluginId: mapping.pluginId,
						fromSchema: physicalSchema,
						toSchema: mapping.targetSchema,
					})
				}
			} else if (mapping.action === 'merge') {
				const archiveName = resolveArchiveName(mapping.archiveSchema, plannedArchiveNames)
				plannedArchiveNames.add(archiveName)
				archivePlan.push({
					ownerId,
					fromSchema: physicalSchema,
					toSchema: archiveName,
					reason: `merged into ${mapping.mergeTarget}`,
				})
			} else {
				unknownSchemas.push({ ownerId, physicalSchema, reason: mapping.reason })
			}
		}

		// Also check for any orphaned pluxel_package_* schemas not listed in active database_instances
		const plannedSources = new Set([
			...renamePlan.map((p) => p.fromSchema),
			...archivePlan.map((p) => p.fromSchema),
			...unknownSchemas.map((p) => p.physicalSchema),
		])
		for (const schemaName of existingSchemas) {
			if (schemaName.startsWith('pluxel_package_') && !plannedSources.has(schemaName)) {
				unknownSchemas.push({
					ownerId: '(no active database_instances row)',
					physicalSchema: schemaName,
					reason: 'Orphaned schema',
				})
			}
		}

		if (unknownSchemas.length > 0) {
			console.warn('\n[warn] Schemas without a mapped plugin:')
			for (const u of unknownSchemas) {
				console.warn(`  - ${u.physicalSchema} (${u.ownerId}): ${u.reason}`)
			}
			if (!values['allow-unknown-schemas']) {
				throw new Error(
					`Found ${unknownSchemas.length} unknown pluxel_package_* schema(s). Pass --allow-unknown-schemas to leave them untouched.`,
				)
			}
		}

		const systemArchiveSchema = resolveArchiveName('pluxel_archive_system', plannedArchiveNames)

		// 3. Export config.json & Vault secrets in memory
		console.log(`\n[3/5] Exporting Pluxel config & Vault secrets...`)
		const configFilePath = resolve(pluxelDataDir, 'fs/services/host/config/config.json')
		let rawConfigs = []
		if (existsSync(configFilePath)) {
			const configDoc = parseSuperJson(await readFile(configFilePath, 'utf8'))
			rawConfigs = Array.isArray(configDoc?.plugins) ? configDoc.plugins : []
		} else {
			console.log(`  No config.json found at ${configFilePath}; skipping config export.`)
		}

		const {
			configs,
			warnings: configWarnings,
			retiredConfigs,
			unknownConfigs,
		} = buildMigratedConfigs(rawConfigs, discovered, process.env)
		for (const w of configWarnings) console.warn(`  [warn] ${w}`)
		for (const r of retiredConfigs) {
			console.log(
				`  [config retired] ${r.ownerId} (${r.reason}; keys: ${r.keys.join(', ') || 'none'})`,
			)
		}
		for (const u of unknownConfigs) {
			console.warn(`  [config unknown] ${u.ownerId} (keys: ${u.keys.join(', ') || 'none'})`)
		}
		for (const [pluginId, cfg] of [...configs.entries()].toSorted((a, b) =>
			a[0].localeCompare(b[0]),
		)) {
			console.log(`  [config] ${pluginId}: keys=[${Object.keys(cfg).join(', ')}]`)
		}

		// Collect all known owner addresses from instances + config.json + static seeds
		const knownOwners = new Map()
		const addOwner = (pkgName, exportName) => {
			const ownerId = `package:${pkgName}::${exportName}`
			if (!knownOwners.has(ownerId)) {
				knownOwners.set(ownerId, {
					ownerId,
					address: {
						definition: { entry: { kind: 'package-root', packageName: pkgName }, exportName },
						variant: 'default',
					},
				})
			}
		}
		for (const seed of KNOWN_VAULT_OWNER_SEEDS) addOwner(seed.packageName, seed.exportName)
		for (const row of instancesRes.rows) {
			const parsed = parsePluxelOwnerId(String(row.owner_id))
			if (parsed?.kind === 'package') addOwner(parsed.packageName, parsed.exportName)
		}
		for (const item of rawConfigs) {
			const ownerId = formatOwnerAddress(item?.owner)
			const parsed = ownerId ? parsePluxelOwnerId(ownerId) : null
			if (parsed?.kind === 'package') addOwner(parsed.packageName, parsed.exportName)
		}

		if (
			!configs.has('storage') &&
			activeInstances.some(
				(row) =>
					LEGACY_STORAGE_OWNER_IDS.has(String(row.owner_id)) ||
					String(row.owner_id) === 'package:@pluxum/attachments::ForumAttachmentsPlugin',
			)
		) {
			const attachmentsCfg = configs.get('attachments')
			configs.set('storage', {
				buckets: [structuredClone(DEFAULT_PLUXEL_LOCAL_BUCKET)],
				activeBucketId:
					typeof attachmentsCfg?.bucketId === 'string' && attachmentsCfg.bucketId
						? attachmentsCfg.bucketId
						: 'default',
				legacyObjectCompat: true,
				source: 'pluxel-cutover',
			})
		}

		const vaultDir = resolve(pluxelDataDir, 'fs/services/vault')
		const vaultResult = await readPluxelVaultSecrets(
			vaultDir,
			[...knownOwners.values()],
			process.env.PLUXEL_VAULT_DEPLOY_IDENTITY ?? '',
		)

		if (!dryRun && configWarnings.length) {
			throw new Error(configWarnings.join('\n'))
		}
		if (
			liveProduction &&
			(!rawConfigs.length ||
				unknownConfigs.length ||
				!vaultResult.present ||
				vaultResult.unknownNamespaces.length)
		) {
			throw new Error(
				'Missing or unmapped production config/vault data; check --pluxel-data and owner mapping',
			)
		}
		let migratedSecrets = []
		if (!vaultResult.present) {
			console.log(`  No Pluxel vault found at ${vaultDir}; skipping secret export.`)
		} else {
			for (const ret of vaultResult.skippedRetired) {
				console.log(
					`  [secret retired] ${ret.ownerId} (${ret.namespace}; keys: ${ret.keys.join(', ')})`,
				)
			}
			for (const unk of vaultResult.unknownNamespaces) {
				console.warn(
					`  [secret unknown] namespace=${unk.namespace} keys=[${unk.keys.join(', ')}] (unmapped owner, skipped)`,
				)
			}
			const vaultMigration = migrateVaultSecrets(vaultResult, discovered)
			for (const ret of vaultMigration.retiredSecrets) {
				console.log(
					`  [secret retired] ${ret.ownerId} (${ret.reason}; keys: ${ret.keys.join(', ')})`,
				)
			}
			for (const skipped of vaultMigration.skippedSecrets) {
				console.warn(
					`  [secret skipped] ${skipped.ownerId} (${skipped.action}; keys: ${skipped.keys.join(', ')})`,
				)
			}
			migratedSecrets = vaultMigration.migratedSecrets
		}

		const storageCfg = configs.get('storage')
		if (storageCfg) {
			const bucket = storageCfg.buckets.find((b) => b.id === storageCfg.activeBucketId)
			if (bucket?.backend?.type === 'remote') {
				console.log(
					`  [storage] remote bucket="${bucket.id}" endpoint=${bucket.backend.endpoint} region=${bucket.backend.region} (legacyObjectCompat=true)`,
				)
				if (bucket.backend.credentials?.type === 'vault') {
					const rawKey =
						bucket.backend.credentials.key ??
						(bucket.id === 'default' ? 's3.credentials' : `s3.${bucket.id}.credentials`)
					const ns = bucket.backend.credentials.namespace
					const candidates = ns ? [`${ns}:${rawKey}`, rawKey] : [rawKey, `forum-storage:${rawKey}`]
					const hasCreds = migratedSecrets.some(
						(s) => s.pluginId === 'storage' && candidates.includes(s.secretKey),
					)
					if (!hasCreds) {
						console.warn(
							`  [warn] Storage bucket "${bucket.id}" references Vault key (${candidates.join(' or ')}) which was not found in Vault; set PLUXUM_STORAGE_S3_ACCESS_KEY_ID and PLUXUM_STORAGE_S3_SECRET_ACCESS_KEY before boot.`,
						)
					}
				}
			} else if (bucket?.backend?.type === 'local') {
				console.log(
					`  [storage] local legacy bucket="${bucket.id}" rootDir=${bucket.backend.rootDir} bucketName=${bucket.backend.bucketName ?? bucket.id} (legacyObjectCompat=true)`,
				)
			}
		}

		// Load or simulate X25519 keyring (never write to disk in dry-run)
		const keyringExisted = existsSync(keyringPath)
		const keyring = await loadOrCreateKeyring(keyringPath, !dryRun)
		if (dryRun) {
			console.log(
				`  [keyring] ${keyringExisted ? 'using existing' : 'would create'} X25519 keyring (kid=${keyring.currentKid})`,
			)
		} else {
			console.log(
				`  [keyring] ${keyringExisted ? 'loaded' : 'created'} X25519 keyring (kid=${keyring.currentKid}) at ${keyringPath}`,
			)
		}
		const activeKeyPair = keyring.keys[keyring.currentKid]
		const sealedSecrets = await Promise.all(
			migratedSecrets.map(async (item) => ({
				pluginId: item.pluginId,
				secretKey: item.secretKey,
				kid: activeKeyPair.kid,
				jwe: await encryptSecret(
					activeKeyPair.publicJwk,
					activeKeyPair.kid,
					{ pluginId: item.pluginId, secretKey: item.secretKey },
					item.plaintext,
				),
			})),
		)
		for (const s of sealedSecrets) {
			console.log(
				`  [secret sealed] ${s.pluginId}/${s.secretKey} (kid=${s.kid}, JWE len=${s.jwe.length})`,
			)
		}

		// 4. Plan / Dry-run or Execute transaction
		console.log(`\n[4/5] Schema cutover & baseline alignment:`)
		console.log(`  Triggers to drop:  ${triggersRes.rows.length}`)
		console.log(`  Roles to clean:    ${pluxelRoles.length}`)
		console.log(
			`  Schemas to rename: ${renamePlan.length} (${renamePlan.filter((p) => p.baseline).length} with baseline, ${unmigratedSchemas.length} unmigrated in checkout)`,
		)
		console.log(
			`  Schemas to archive:${archivePlan.length} merged + 1 system -> ${systemArchiveSchema}`,
		)

		if (dryRun) {
			console.log('\n--- Dry-run SQL Plan ---')
			console.log('BEGIN;')
			for (const tr of triggersRes.rows) {
				console.log(
					`DROP TRIGGER IF EXISTS ${quoteIdent(tr.trigger_name)} ON ${quoteIdent(tr.schema_name)}.${quoteIdent(tr.table_name)};`,
				)
			}
			for (const role of pluxelRoles) {
				console.log(`REASSIGN OWNED BY ${quoteIdent(role)} TO CURRENT_USER;`)
				console.log(`DROP OWNED BY ${quoteIdent(role)};`)
				const otherDbs = otherDbRoleDeps.get(role)
				if (values['skip-role-drop'] || (otherDbs && otherDbs.length > 0)) {
					console.log(
						`-- SKIP DROP ROLE ${quoteIdent(role)} (${values['skip-role-drop'] ? '--skip-role-drop' : `referenced in other DB: ${otherDbs.join(', ')}`})`,
					)
				} else {
					console.log(`DROP ROLE ${quoteIdent(role)};`)
				}
			}
			for (const item of renamePlan) {
				console.log(
					`ALTER SCHEMA ${quoteIdent(item.fromSchema)} RENAME TO ${quoteIdent(item.toSchema)};`,
				)
			}
			for (const item of archivePlan) {
				console.log(
					`ALTER SCHEMA ${quoteIdent(item.fromSchema)} RENAME TO ${quoteIdent(item.toSchema)}; -- ${item.reason}`,
				)
			}
			console.log(`ALTER SCHEMA "pluxel_system" RENAME TO ${quoteIdent(systemArchiveSchema)};`)
			console.log('-- CREATE SCHEMA IF NOT EXISTS "pluxum" + system tables')
			for (const item of renamePlan) {
				if (item.baseline) {
					console.log(
						`-- Verify baseline & register: ${item.pluginId} (${item.baseline.filename}, sha256=${item.baseline.sha256})`,
					)
				} else {
					console.log(`-- UNMIGRATED schema (no baseline in checkout): ${item.toSchema}`)
				}
			}
			console.log(`-- Upsert ${configs.size} config row(s) into "pluxum"."config"`)
			console.log(`-- Upsert ${sealedSecrets.length} JWE secret row(s) into "pluxum"."secrets"`)
			console.log('COMMIT;')

			// Run read-only PGlite baseline structure verification in dry-run!
			const baselineItems = renamePlan.filter((p) => p.baseline)
			if (baselineItems.length > 0) {
				console.log(
					'\n--- Dry-run Baseline Structure Verification (read-only PG SELECT vs in-memory PGlite) ---',
				)
				const { PGlite } = await import(
					pathToFileURL(requireFromRuntime.resolve('@electric-sql/pglite')).href
				)
				const pglite = new PGlite()
				await pglite.waitReady
				try {
					await runSequential(baselineItems, async (item) => {
						await runSequential(splitSqlStatements(item.baseline.sql), (stmt) => pglite.query(stmt))
						const actual = await introspectSchemaStructure(client, item.fromSchema, {
							ignoreOutboxTriggers: true,
							extraNormalizeSchemas: [item.toSchema],
						})
						const expected = await introspectSchemaStructure(pglite, item.toSchema, {
							ignoreOutboxTriggers: false,
							extraNormalizeSchemas: [item.fromSchema],
						})
						const diffs = diffSchemaStructures(actual, expected)
						if (diffs.length > 0) {
							throw new Error(
								`Structure mismatch for plugin "${item.pluginId}" (${item.fromSchema} vs ${item.baseline.path}):\n${diffs.join('\n')}`,
							)
						}
						console.log(
							`  [ok] ${item.pluginId}: ${item.fromSchema} matches ${item.baseline.filename} (${actual.tables.length} tables, ${actual.indexes.length} indexes, ${actual.constraints.length} constraints)`,
						)
					})
				} finally {
					await pglite.close()
				}
			}
		} else {
			// Single-transaction cutover on target PostgreSQL
			await client.query('BEGIN')
			try {
				await client.query(`SET LOCAL search_path TO public`)

				// 4a. Drop Pluxel triggers on plugin tables
				await runSequential(triggersRes.rows, async (tr) => {
					await client.query(
						`DROP TRIGGER IF EXISTS ${quoteIdent(tr.trigger_name)} ON ${quoteIdent(tr.schema_name)}.${quoteIdent(tr.table_name)}`,
					)
				})

				// 4b. Reassign owned, revoke/drop owned, and drop per-plugin _r roles when safe
				const skippedRoles = []
				const droppedRoles = []
				await runSequential(pluxelRoles, async (role) => {
					await client.query(`REASSIGN OWNED BY ${quoteIdent(role)} TO CURRENT_USER`)
					await client.query(`DROP OWNED BY ${quoteIdent(role)}`)
					const otherDbs = otherDbRoleDeps.get(role)
					if (values['skip-role-drop'] || (otherDbs && otherDbs.length > 0)) {
						skippedRoles.push({
							role,
							reason: values['skip-role-drop']
								? '--skip-role-drop'
								: `referenced in ${otherDbs.join(', ')}`,
						})
					} else {
						await client.query(`DROP ROLE ${quoteIdent(role)}`)
						droppedRoles.push(role)
					}
				})
				console.log(
					`  Dropped ${droppedRoles.length} role(s)${skippedRoles.length > 0 ? `, skipped ${skippedRoles.length} role(s) referenced by other DBs` : ''}`,
				)

				// 4c. Rename live plugin schemas -> plugin_<id>
				await runSequential(renamePlan, async (item) => {
					await client.query(
						`ALTER SCHEMA ${quoteIdent(item.fromSchema)} RENAME TO ${quoteIdent(item.toSchema)}`,
					)
				})

				// 4d. Archive merged schemas -> pluxel_archive_*
				await runSequential(archivePlan, async (item) => {
					await client.query(
						`ALTER SCHEMA ${quoteIdent(item.fromSchema)} RENAME TO ${quoteIdent(item.toSchema)}`,
					)
				})

				// 4e. Retire pluxel_system -> pluxel_archive_system
				await client.query(
					`ALTER SCHEMA "pluxel_system" RENAME TO ${quoteIdent(systemArchiveSchema)}`,
				)

				// 4f. Ensure `pluxum` system schema
				await ensureSystemTablesSql((sql, params) => client.query(sql, params))

				// 4g. Apply each baseline into a scratch schema inside PG19, diff structure, and register
				await runSequential(
					renamePlan.filter((p) => p.baseline),
					async (item) => {
						const scratchSchema = `pluxel_cutover_scratch_${item.pluginId.replaceAll('-', '_')}`
						const scratchSql = rewriteBaselineSchema(
							item.baseline.sql,
							item.toSchema,
							scratchSchema,
						)
						await client.query(`DROP SCHEMA IF EXISTS ${quoteIdent(scratchSchema)} CASCADE`)
						await client.query(`SET LOCAL search_path TO ${quoteIdent(scratchSchema)}, public`)
						for (const stmt of splitSqlStatements(scratchSql)) {
							// oxlint-disable-next-line no-await-in-loop -- sequential DDL execution inside single cutover tx
							await client.query(stmt)
						}
						await client.query(`SET LOCAL search_path TO public`)
						const actual = await introspectSchemaStructure(client, item.toSchema, {
							ignoreOutboxTriggers: false,
							extraNormalizeSchemas: [scratchSchema],
						})
						const expected = await introspectSchemaStructure(client, scratchSchema, {
							ignoreOutboxTriggers: false,
							extraNormalizeSchemas: [item.toSchema],
						})
						await client.query(`DROP SCHEMA ${quoteIdent(scratchSchema)} CASCADE`)

						const diffs = diffSchemaStructures(actual, expected)
						if (diffs.length > 0) {
							throw new Error(
								`Structure mismatch for plugin "${item.pluginId}" (${item.toSchema} vs ${item.baseline.path}):\n${diffs.join('\n')}`,
							)
						}

						const existingMig = await client.query(
							`SELECT "sha256" FROM "pluxum"."migrations" WHERE "plugin_id" = $1 AND "filename" = $2`,
							[item.pluginId, item.baseline.filename],
						)
						if (existingMig.rows.length > 0) {
							if (existingMig.rows[0].sha256 !== item.baseline.sha256) {
								throw new Error(
									`Existing migration checksum mismatch for ${item.pluginId}/${item.baseline.filename}`,
								)
							}
						} else {
							await client.query(
								`INSERT INTO "pluxum"."migrations" ("plugin_id", "filename", "sha256") VALUES ($1, $2, $3)`,
								[item.pluginId, item.baseline.filename, item.baseline.sha256],
							)
						}
						console.log(
							`  [baseline ok] ${item.pluginId}: ${item.toSchema} verified & registered (${item.baseline.sha256.slice(0, 12)}...)`,
						)
					},
				)

				// 4h. Import pluxum.config
				await runSequential([...configs.entries()], async ([pluginId, value]) => {
					await client.query(
						`INSERT INTO "pluxum"."config" ("plugin_id", "value", "revision", "updated_at")
						 VALUES ($1, $2::jsonb, 1, now())
						 ON CONFLICT ("plugin_id") DO UPDATE
						 SET "value" = EXCLUDED."value", "revision" = "pluxum"."config"."revision" + 1, "updated_at" = now()`,
						[pluginId, JSON.stringify(value)],
					)
				})

				// 4i. Import pluxum.secrets (JWE sealed)
				await runSequential(sealedSecrets, async (item) => {
					await client.query(
						`INSERT INTO "pluxum"."secrets" ("plugin_id", "secret_key", "jwe", "kid", "updated_at")
						 VALUES ($1, $2, $3, $4, now())
						 ON CONFLICT ("plugin_id", "secret_key") DO UPDATE
						 SET "jwe" = EXCLUDED."jwe", "kid" = EXCLUDED."kid", "updated_at" = now()`,
						[item.pluginId, item.secretKey, item.jwe, item.kid],
					)
				})

				await client.query('COMMIT')
				console.log('  Transaction COMMITTED successfully.')
			} catch (error) {
				await client.query('ROLLBACK').catch(() => {})
				throw error
			}
		}

		// 5. Summary of unmigrated schemas + smoke checks + rollback recipe
		console.log('\n[5/5] Cutover Summary:')
		console.log(
			`  Migrated & baseline-verified: ${
				renamePlan
					.filter((p) => p.baseline)
					.map((p) => p.pluginId)
					.join(', ') || 'none'
			}`,
		)
		if (unmigratedSchemas.length > 0) {
			console.log(
				`  Renamed (unmigrated in checkout, no baseline registered): ${unmigratedSchemas.map((u) => `${u.pluginId}->${u.toSchema}`).join(', ')}`,
			)
		}
		console.log(`  Merged & archived: ${archivePlan.map((a) => a.toSchema).join(', ')}`)
		console.log(`  System schema archived: pluxel_system -> ${systemArchiveSchema}`)
		printSmokeChecksAndRollback(
			backupSampleFile,
			dbUrl,
			existsSync('/usr/bin/pg_dump') ? null : pgContainer,
		)
	} finally {
		await client.end()
	}
}

const thisFile = fileURLToPath(import.meta.url)
if (process.argv[1] && resolve(process.argv[1]) === resolve(thisFile)) {
	await main()
}
