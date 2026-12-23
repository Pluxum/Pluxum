import { createHash } from 'node:crypto'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import {
	PLUGIN_ID_RE,
	type PluxumCapabilitiesManifest,
	type PluxumPackageManifest,
} from '@pluxum/sdk'
import { z } from 'zod'
import { isEnoent, runSequential } from '../internal.ts'
import {
	readPluginManifest,
	resolveSafeEntryPath,
	type MigrationFileReview,
} from '../loader/manifest.ts'
import { PLUGIN_WEB_CLIENT, PLUGIN_WEB_DIR } from '../loader/web-bundle.ts'
import { scanDestructiveSql, sha256Hex } from '../migrate/sql-safety.ts'

/** Default release cooldown period before installing a newly published version (24 hours). */
export const COOLDOWN_MS = 24 * 60 * 60 * 1000

/**
 * Why an entry is refused: a symlink, a hardlinked regular file (`nlink > 1`), or a
 * `special-file` that is neither a directory nor a regular file (FIFO, socket, device, ...).
 */
export type LinkViolationReason = 'symlink' | 'hardlink' | 'special-file'

export interface SymlinkViolation {
	readonly path: string
	readonly reason: LinkViolationReason
}

export interface PluginSourceRepository {
	readonly url: string
	/** The forge's own numbers. A freed repository name can be registered again, these cannot. */
	readonly id: string | null
	readonly ownerId: string | null
}

export interface PluginSigstoreInfo {
	readonly verified: boolean
	readonly issuer?: string
	readonly subject?: string
	/** The repository the CI job ran for, as the certificate names it. */
	readonly repository?: PluginSourceRepository
	readonly transparencyLogUrl?: string
	readonly error?: string
}

export interface BuildPluginInstallReviewOptions {
	readonly publishedAt?: Date | string | number | null
	readonly now?: Date | number
	readonly cooldownMs?: number
	readonly publisher?: string
	readonly sigstore?: PluginSigstoreInfo
	readonly marketReviewed?: boolean
	readonly changelog?: string
}

export interface PluginInstallReview {
	readonly pluginDir: string
	readonly entryPath: string
	readonly manifest: PluxumPackageManifest
	readonly id: string
	readonly name: string
	readonly version: string
	readonly title: Readonly<Record<string, string>> | undefined
	readonly engine: string | undefined
	readonly category: string | undefined
	readonly capabilities: PluxumCapabilitiesManifest | undefined
	readonly inject: readonly string[]
	readonly optional: readonly string[]
	readonly provides: string | null
	readonly dependencies: Readonly<Record<string, string>>
	readonly peerDependencies: Readonly<Record<string, string>>
	readonly fileCount: number
	readonly totalBytes: number
	/** Ships code that runs in every visitor's browser. */
	readonly hasBrowserCode: boolean
	/** SHA-256 over the path and content of every regular file, so any later edit is noticed. */
	readonly contentDigest: string
	readonly migrations: readonly MigrationFileReview[]
	readonly hasDestructiveSql: boolean
	readonly publishedAt: string | null
	readonly cooldownMs: number
	readonly cooldownBlocked: boolean
	readonly symlinkViolations: readonly SymlinkViolation[]
	readonly publisher: string | undefined
	readonly sigstore: PluginSigstoreInfo | undefined
	readonly marketReviewed: boolean
	readonly changelog: string | undefined
}

const PackageDependenciesSchema = z.object({
	dependencies: z.record(z.string(), z.string()).default({}),
	peerDependencies: z.record(z.string(), z.string()).default({}),
})

const FallbackCapabilitiesSchema = z.object({
	database: z.boolean().optional(),
	secrets: z.boolean().optional(),
	network: z.array(z.string()).optional(),
	storage: z.boolean().optional(),
	slots: z.array(z.string()).optional(),
	pages: z.array(z.string()).optional(),
	permissions: z.array(z.string()).optional(),
	hooks: z.array(z.string()).optional(),
})

const FallbackPackageJsonSchema = z.object({
	name: z.string(),
	version: z.string(),
	main: z.string().optional(),
	module: z.string().optional(),
	exports: z.union([z.string(), z.record(z.string(), z.unknown())]).optional(),
	pluxum: z.object({
		id: z.string().regex(PLUGIN_ID_RE, 'must be a valid plugin id'),
		engine: z.string().optional(),
		title: z.record(z.string(), z.string()).optional(),
		category: z.string().optional(),
		inject: z.array(z.string()).default([]),
		optional: z.array(z.string()).default([]),
		provides: z.string().nullable().default(null),
		capabilities: FallbackCapabilitiesSchema.optional(),
		legacyExtId: z.string().optional(),
		entry: z.string().optional(),
	}),
})

const ConditionsSchema = z.object({
	import: z.string().optional(),
	default: z.string().optional(),
})

async function parseManifestFromRawJson(
	resolvedDir: string,
	rawPkg: unknown,
): Promise<{ readonly manifest: PluxumPackageManifest; readonly entryPath: string }> {
	const parsed = FallbackPackageJsonSchema.safeParse(rawPkg)
	if (!parsed.success) {
		throw new TypeError(
			`Invalid package.json in "${resolvedDir}": ${z.prettifyError(parsed.error)}`,
		)
	}
	const pkg = parsed.data
	const dot = typeof pkg.exports === 'object' ? pkg.exports['.'] : pkg.exports
	const conditions = ConditionsSchema.safeParse(dot).data
	const exported = typeof dot === 'string' ? dot : (conditions?.import ?? conditions?.default)
	const entrySpecifier = pkg.pluxum.entry || exported || pkg.module || pkg.main || 'dist/server.mjs'
	return {
		entryPath: await resolveSafeEntryPath(resolvedDir, entrySpecifier),
		manifest: {
			name: pkg.name,
			version: pkg.version,
			main: pkg.main,
			module: pkg.module,
			exports: typeof pkg.exports === 'object' ? pkg.exports : undefined,
			pluxum: pkg.pluxum,
		},
	}
}

function toTimestampMs(value: Date | string | number): number {
	if (value instanceof Date) return value.getTime()
	if (typeof value === 'number') return value
	return Date.parse(value)
}

/**
 * Returns `true` when `publishedAt` is within `cooldownMs` of `now` (or in the
 * future), or cannot be parsed as a valid timestamp (fail-closed). Returns
 * `false` when no `publishedAt` metadata is provided.
 */
export function isWithinCooldownPeriod(
	publishedAt: Date | string | number | null | undefined,
	now: Date | number = Date.now(),
	cooldownMs: number = COOLDOWN_MS,
): boolean {
	if (publishedAt === undefined || publishedAt === null) return false
	const publishedMs = toTimestampMs(publishedAt)
	const nowMs = now instanceof Date ? now.getTime() : now
	if (!Number.isFinite(publishedMs) || !Number.isFinite(nowMs)) return true
	return nowMs - publishedMs < cooldownMs
}

function normalizeRelativePath(baseDir: string, fullPath: string): string {
	const rel = relative(baseDir, fullPath)
	return rel === '' ? '.' : rel.replaceAll('\\', '/')
}

interface DirectoryAudit {
	readonly fileCount: number
	readonly totalBytes: number
	readonly hasBrowserCode: boolean
	readonly contentDigest: string
	readonly symlinkViolations: readonly SymlinkViolation[]
}

async function auditDirectory(rootDir: string): Promise<DirectoryAudit> {
	let fileCount = 0
	let totalBytes = 0
	const symlinkViolations: SymlinkViolation[] = []
	const files: string[] = []

	async function walk(currentDir: string): Promise<void> {
		const entries = (await readdir(currentDir)).toSorted()
		await Promise.all(
			entries.map(async (entryName) => {
				const fullPath = resolve(currentDir, entryName)
				const relPath = normalizeRelativePath(rootDir, fullPath)
				const stat = await lstat(fullPath)
				if (stat.isSymbolicLink()) {
					symlinkViolations.push({ path: relPath, reason: 'symlink' })
					return
				}
				if (stat.isDirectory()) {
					await walk(fullPath)
					return
				}
				if (stat.isFile()) {
					if (stat.nlink > 1) {
						symlinkViolations.push({ path: relPath, reason: 'hardlink' })
					}
					fileCount += 1
					totalBytes += stat.size
					files.push(relPath)
					return
				}
				symlinkViolations.push({ path: relPath, reason: 'special-file' })
			}),
		)
	}

	const rootStat = await lstat(rootDir)
	if (rootStat.isSymbolicLink()) {
		symlinkViolations.push({ path: '.', reason: 'symlink' })
		return { fileCount, totalBytes, hasBrowserCode: false, contentDigest: '', symlinkViolations }
	}
	await walk(rootDir)
	symlinkViolations.sort((a, b) => a.path.localeCompare(b.path))
	const hash = createHash('sha256')
	await runSequential(files.toSorted(), async (relPath) => {
		const content = await readFile(resolve(rootDir, relPath))
		hash.update(JSON.stringify([relPath, content.byteLength]))
		hash.update(content)
	})
	return {
		fileCount,
		totalBytes,
		hasBrowserCode: files.includes(`${PLUGIN_WEB_DIR}/${PLUGIN_WEB_CLIENT}`),
		contentDigest: hash.digest('hex'),
		symlinkViolations,
	}
}

async function readSafeMigrations(
	migrationsDir: string,
	violatingPaths: ReadonlySet<string>,
): Promise<readonly MigrationFileReview[]> {
	if (violatingPaths.has('migrations')) return []
	let files: string[]
	try {
		files = (await readdir(migrationsDir)).filter((name) => name.endsWith('.sql')).toSorted()
	} catch (error) {
		if (isEnoent(error)) return []
		throw error
	}

	const entries = await Promise.all(
		files.map(async (filename): Promise<MigrationFileReview | null> => {
			if (violatingPaths.has(`migrations/${filename}`)) return null
			const filePath = resolve(migrationsDir, filename)
			const stat = await lstat(filePath)
			if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink > 1) return null
			const sql = await readFile(filePath, 'utf8')
			return {
				filename,
				path: filePath,
				sha256: sha256Hex(sql),
				sql,
				destructiveFindings: scanDestructiveSql(sql),
			}
		}),
	)
	return entries.filter((entry): entry is MigrationFileReview => entry !== null)
}

/**
 * Generates a pure static review for an unpacked plugin directory without
 * importing or executing any plugin JavaScript.
 */
export async function buildPluginInstallReview(
	dir: string,
	options: BuildPluginInstallReviewOptions = {},
): Promise<PluginInstallReview> {
	const resolvedDir = resolve(dir)
	const audit = await auditDirectory(resolvedDir)
	const violatingPaths = new Set(audit.symlinkViolations.map((item) => item.path))

	if (violatingPaths.has('.')) {
		throw new Error(`Refusing to review symlinked plugin directory "${resolvedDir}"`)
	}
	if (violatingPaths.has('package.json')) {
		throw new Error(
			`Refusing to read symlinked, hardlinked, or special-file package.json in "${resolvedDir}"`,
		)
	}

	const hasMigrationViolation = audit.symlinkViolations.some(
		(item) => item.path === 'migrations' || item.path.startsWith('migrations/'),
	)

	const rawPkg: unknown = JSON.parse(await readFile(resolve(resolvedDir, 'package.json'), 'utf8'))
	const depsParsed = PackageDependenciesSchema.safeParse(rawPkg)
	const dependencies = depsParsed.success ? depsParsed.data.dependencies : {}
	const peerDependencies = depsParsed.success ? depsParsed.data.peerDependencies : {}

	let entryPath: string
	let manifest: PluxumPackageManifest
	let migrations: readonly MigrationFileReview[]

	if (hasMigrationViolation) {
		const parsed = await parseManifestFromRawJson(resolvedDir, rawPkg)
		entryPath = parsed.entryPath
		manifest = parsed.manifest
		migrations = await readSafeMigrations(resolve(resolvedDir, 'migrations'), violatingPaths)
	} else {
		const staticReview = await readPluginManifest(resolvedDir)
		entryPath = staticReview.entryPath
		manifest = staticReview.manifest
		migrations = staticReview.migrations
	}

	const cooldownMs = options.cooldownMs ?? COOLDOWN_MS
	const now = options.now ?? Date.now()
	const cooldownBlocked = isWithinCooldownPeriod(options.publishedAt, now, cooldownMs)
	const publishedMs =
		options.publishedAt === undefined || options.publishedAt === null
			? null
			: toTimestampMs(options.publishedAt)
	const publishedAt =
		publishedMs !== null && Number.isFinite(publishedMs)
			? new Date(publishedMs).toISOString()
			: null

	const hasDestructiveSql = migrations.some((migration) => migration.destructiveFindings.length > 0)

	return {
		pluginDir: resolvedDir,
		entryPath,
		manifest,
		id: manifest.pluxum.id,
		name: manifest.name,
		version: manifest.version,
		title: manifest.pluxum.title,
		engine: manifest.pluxum.engine,
		category: manifest.pluxum.category,
		capabilities: manifest.pluxum.capabilities,
		inject: manifest.pluxum.inject ?? [],
		optional: manifest.pluxum.optional ?? [],
		provides: manifest.pluxum.provides ?? null,
		dependencies,
		peerDependencies,
		fileCount: audit.fileCount,
		totalBytes: audit.totalBytes,
		hasBrowserCode: audit.hasBrowserCode,
		contentDigest: audit.contentDigest,
		migrations,
		hasDestructiveSql,
		publishedAt,
		cooldownMs,
		cooldownBlocked,
		symlinkViolations: audit.symlinkViolations,
		publisher: options.publisher,
		sigstore: options.sigstore,
		marketReviewed: options.marketReviewed ?? false,
		changelog: options.changelog,
	}
}
