import { lstat, readFile, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { PLUGIN_ID_RE, type PluxumPackageManifest } from '@pluxum/sdk'
import { z } from 'zod'
import { isEnoent } from '../internal.ts'
import { readMigrationsFromDir } from '../migrate/runner.ts'
import { scanDestructiveSql, sha256Hex, type DestructiveSqlFinding } from '../migrate/sql-safety.ts'

export interface MigrationFileReview {
	readonly filename: string
	readonly path: string
	readonly sha256: string
	readonly sql: string
	readonly destructiveFindings: readonly DestructiveSqlFinding[]
}

export interface StaticPluginReview {
	readonly pluginDir: string
	readonly entryPath: string
	readonly manifest: PluxumPackageManifest
	readonly migrations: readonly MigrationFileReview[]
}

export interface PluginTopologyDescriptor {
	readonly id: string
	readonly inject?: readonly string[]
	readonly optional?: readonly string[]
	readonly provides?: string | null
}

export interface MissingDependencyInfo {
	readonly pluginId: string
	readonly missingServices: readonly string[]
}

export interface TopoSortResult {
	readonly order: readonly string[]
	readonly missingDependencies: readonly MissingDependencyInfo[]
	readonly cycles: readonly string[]
	readonly duplicateProviders: Readonly<Record<string, readonly string[]>>
}

const strings = z.array(z.string())
const flag = z.boolean().optional()

const Capabilities = z.object({
	database: flag,
	secrets: flag,
	network: strings.optional(),
	storage: flag,
	slots: strings.optional(),
	pages: strings.optional(),
	permissions: strings.optional(),
	hooks: strings.optional(),
})

/** Rows of `pluxum.config` that belong to the host, which a plugin of the same ID would overwrite. */
const RESERVED_PLUGIN_IDS: ReadonlySet<string> = new Set(['storage', 'plugin-safety'])

const PackageJson = z.object({
	name: z.string(),
	version: z.string(),
	main: z.string().optional(),
	module: z.string().optional(),
	exports: z.union([z.string(), z.record(z.string(), z.unknown())]).optional(),
	pluxum: z.object({
		id: z
			.string()
			.regex(PLUGIN_ID_RE, 'must be a valid plugin id')
			.refine((id) => !RESERVED_PLUGIN_IDS.has(id), 'is reserved by the host'),
		engine: z.string().optional(),
		title: z.record(z.string(), z.string()).optional(),
		category: z.string().optional(),
		inject: strings.default([]),
		optional: strings.default([]),
		provides: z.string().nullable().default(null),
		capabilities: Capabilities.optional(),
		legacyExtId: z.string().optional(),
		entry: z.string().optional(),
	}),
})

const Conditions = z.object({ import: z.string().optional(), default: z.string().optional() })

/**
 * Resolves `target` beneath `baseDir` and rejects lexical traversal, any symlinked path segment
 * below `baseDir`, and (for an existing target) a `realpath` that escapes `realpath(baseDir)`.
 * A not-yet-existing entry is allowed; nothing below the first missing segment can be followed.
 */
export async function resolveSafeEntryPath(baseDir: string, target: string): Promise<string> {
	const resolvedBase = resolve(baseDir)
	const resolvedTarget = resolve(resolvedBase, target)
	const rel = relative(resolvedBase, resolvedTarget)
	const escapes = () =>
		new Error(`Plugin entry path "${target}" escapes plugin directory "${baseDir}"`)
	if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) throw escapes()

	const segments = rel.split(sep).filter((segment) => segment.length > 0)
	let current = resolvedBase
	let exists = true
	for (const segment of segments) {
		current = resolve(current, segment)
		// oxlint-disable-next-line no-await-in-loop -- each segment must be checked in order
		const entry = await lstat(current).catch((error: unknown) => {
			if (isEnoent(error)) return null
			throw error
		})
		if (entry === null) {
			exists = false
			break
		}
		if (entry.isSymbolicLink()) {
			throw new Error(`Plugin entry path "${target}" traverses a symlink in "${baseDir}"`)
		}
	}

	if (exists) {
		const [realBase, realTarget] = await Promise.all([
			realpath(resolvedBase),
			realpath(resolvedTarget),
		])
		const realRel = relative(realBase, realTarget)
		if (realRel === '' || realRel.startsWith('..') || isAbsolute(realRel)) throw escapes()
	}
	return resolvedTarget
}

function pickEntrySpecifier(pkg: z.infer<typeof PackageJson>): string {
	const dot = typeof pkg.exports === 'object' ? pkg.exports['.'] : pkg.exports
	const conditions = Conditions.safeParse(dot).data
	const exported = typeof dot === 'string' ? dot : (conditions?.import ?? conditions?.default)
	return pkg.pluxum.entry || exported || pkg.module || pkg.main || 'dist/server.mjs'
}

/** Checks a parsed `package.json` and resolves its entry inside the plugin directory. */
export async function parsePluginManifest(
	resolvedDir: string,
	pkgJson: unknown,
): Promise<{ readonly manifest: PluxumPackageManifest; readonly entryPath: string }> {
	const parsed = PackageJson.safeParse(pkgJson)
	if (!parsed.success) {
		throw new TypeError(
			`Invalid package.json in "${resolvedDir}": ${z.prettifyError(parsed.error)}`,
		)
	}
	const pkg = parsed.data
	return {
		entryPath: await resolveSafeEntryPath(resolvedDir, pickEntrySpecifier(pkg)),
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

/**
 * Reads an unpacked external plugin directory purely from `package.json` and
 * `migrations/*.sql` without importing or executing any plugin JavaScript.
 */
export async function readPluginManifest(pluginDir: string): Promise<StaticPluginReview> {
	const resolvedDir = resolve(pluginDir)
	const pkgJson: unknown = JSON.parse(await readFile(resolve(resolvedDir, 'package.json'), 'utf8'))
	const { manifest, entryPath } = await parsePluginManifest(resolvedDir, pkgJson)
	const migrationsDir = resolve(resolvedDir, 'migrations')
	const scripts = await readMigrationsFromDir(migrationsDir)

	return {
		pluginDir: resolvedDir,
		entryPath,
		manifest,
		migrations: scripts.map(({ filename, sql }) => ({
			filename,
			path: resolve(migrationsDir, filename),
			sha256: sha256Hex(sql),
			sql,
			destructiveFindings: scanDestructiveSql(sql),
		})),
	}
}

/**
 * Computes deterministic topological startup order across plugins, tracking missing
 * required dependencies (`inject`), optional service ordering, and dependency cycles.
 */
export function topoSortPlugins(descriptors: readonly PluginTopologyDescriptor[]): TopoSortResult {
	const providersByService = new Map<string, string[]>()
	for (const desc of descriptors) {
		if (!desc.provides) continue
		const list = providersByService.get(desc.provides) ?? []
		list.push(desc.id)
		providersByService.set(desc.provides, list)
	}
	const providerOf = (service: string): string | undefined => providersByService.get(service)?.[0]

	const duplicateProviders: Record<string, readonly string[]> = {}
	for (const [service, ids] of providersByService) {
		if (ids.length > 1) duplicateProviders[service] = ids
	}

	const blocked = new Map<string, Set<string>>()
	let changed = true
	while (changed) {
		changed = false
		for (const desc of descriptors) {
			const missing = blocked.get(desc.id) ?? new Set<string>()
			for (const reqService of desc.inject ?? []) {
				const providerId = providerOf(reqService)
				if (!providerId || blocked.has(providerId)) {
					if (!missing.has(reqService)) {
						missing.add(reqService)
						changed = true
					}
				}
			}
			if (missing.size > 0 && !blocked.has(desc.id)) {
				blocked.set(desc.id, missing)
				changed = true
			}
		}
	}

	const missingDependencies: MissingDependencyInfo[] = []
	const runnable: PluginTopologyDescriptor[] = []
	for (const desc of descriptors) {
		const missing = blocked.get(desc.id)
		if (missing && missing.size > 0) {
			missingDependencies.push({ pluginId: desc.id, missingServices: [...missing] })
		} else {
			runnable.push(desc)
		}
	}

	const inDegree = new Map<string, number>()
	const adjacency = new Map<string, Set<string>>()
	for (const desc of runnable) {
		inDegree.set(desc.id, 0)
		adjacency.set(desc.id, new Set())
	}

	for (const desc of runnable) {
		for (const service of [...(desc.inject ?? []), ...(desc.optional ?? [])]) {
			const providerId = providerOf(service)
			if (!providerId || blocked.has(providerId)) continue
			// A self-dependency is an edge like any other and so shows up as a cycle.
			const edges = adjacency.get(providerId)
			if (edges && !edges.has(desc.id)) {
				edges.add(desc.id)
				inDegree.set(desc.id, (inDegree.get(desc.id) ?? 0) + 1)
			}
		}
	}

	const queue: string[] = []
	for (const desc of runnable) {
		if ((inDegree.get(desc.id) ?? 0) === 0) queue.push(desc.id)
	}

	const order: string[] = []
	while (queue.length > 0) {
		const current = queue.shift()
		if (!current) continue
		order.push(current)
		for (const dependent of adjacency.get(current) ?? []) {
			const nextDegree = (inDegree.get(dependent) ?? 0) - 1
			inDegree.set(dependent, nextDegree)
			if (nextDegree === 0) queue.push(dependent)
		}
	}

	const orderSet = new Set(order)
	const cycles = runnable.map((desc) => desc.id).filter((id) => !orderSet.has(id))

	return {
		order,
		missingDependencies,
		cycles,
		duplicateProviders,
	}
}
