import { readdir, readFile } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { PLUGIN_ID_RE, type PluxumPackageManifest, type PluxumPackageMetadata } from '@pluxum/sdk'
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

function toPlainObject(value: unknown): Record<string, unknown> | undefined {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
	return Object.fromEntries(Object.entries(value))
}

function asStringRecord(value: unknown): Readonly<Record<string, string>> | undefined {
	const obj = toPlainObject(value)
	if (!obj) return undefined
	const out: Record<string, string> = {}
	for (const [key, entry] of Object.entries(obj)) {
		if (typeof entry === 'string') out[key] = entry
	}
	return out
}

function asCapabilities(value: unknown): PluxumPackageMetadata['capabilities'] | undefined {
	const obj = toPlainObject(value)
	if (!obj) return undefined
	return {
		database: typeof obj.database === 'boolean' ? obj.database : undefined,
		secrets: typeof obj.secrets === 'boolean' ? obj.secrets : undefined,
		network: Array.isArray(obj.network)
			? obj.network.filter((x): x is string => typeof x === 'string')
			: undefined,
		storage: typeof obj.storage === 'boolean' ? obj.storage : undefined,
		slots: Array.isArray(obj.slots)
			? obj.slots.filter((x): x is string => typeof x === 'string')
			: undefined,
		pages: Array.isArray(obj.pages)
			? obj.pages.filter((x): x is string => typeof x === 'string')
			: undefined,
		permissions: Array.isArray(obj.permissions)
			? obj.permissions.filter((x): x is string => typeof x === 'string')
			: undefined,
		hooks: Array.isArray(obj.hooks)
			? obj.hooks.filter((x): x is string => typeof x === 'string')
			: undefined,
	}
}

function asStringArray(value: unknown, label: string): string[] {
	if (value === undefined) return []
	if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
		throw new TypeError(`Invalid ${label}: expected array of strings`)
	}
	return [...value]
}

function resolveSafePath(baseDir: string, target: string): string {
	const resolvedBase = resolve(baseDir)
	const resolvedTarget = resolve(resolvedBase, target)
	const rel = relative(resolvedBase, resolvedTarget)
	if (rel.startsWith('..') || isAbsolute(rel)) {
		throw new Error(`Plugin entry path "${target}" escapes plugin directory "${baseDir}"`)
	}
	return resolvedTarget
}

function pickEntrySpecifier(pkg: Record<string, unknown>, meta: PluxumPackageMetadata): string {
	if (typeof meta.entry === 'string' && meta.entry.length > 0) return meta.entry
	const exportsField = toPlainObject(pkg.exports)
	const dotExport = exportsField ? exportsField['.'] : undefined
	if (typeof dotExport === 'string') return dotExport
	const dotObj = toPlainObject(dotExport)
	if (dotObj) {
		if (typeof dotObj.import === 'string') return dotObj.import
		if (typeof dotObj.default === 'string') return dotObj.default
	}
	if (typeof pkg.module === 'string') return pkg.module
	if (typeof pkg.main === 'string') return pkg.main
	return 'dist/server.mjs'
}

/**
 * Reads an unpacked external plugin directory purely from `package.json` and
 * `migrations/*.sql` without importing or executing any plugin JavaScript.
 */
export async function readPluginManifest(pluginDir: string): Promise<StaticPluginReview> {
	const resolvedDir = resolve(pluginDir)
	const pkgRaw = await readFile(resolve(resolvedDir, 'package.json'), 'utf8')
	const pkgJson: unknown = JSON.parse(pkgRaw)
	const pkg = toPlainObject(pkgJson)
	if (!pkg) throw new TypeError(`Invalid package.json in "${resolvedDir}"`)

	const name = pkg.name
	const version = pkg.version
	if (typeof name !== 'string' || typeof version !== 'string') {
		throw new TypeError(`package.json in "${resolvedDir}" must declare string name and version`)
	}

	const rawPluxum = toPlainObject(pkg.pluxum)
	if (!rawPluxum || typeof rawPluxum.id !== 'string' || !PLUGIN_ID_RE.test(rawPluxum.id)) {
		throw new TypeError(`package.json#pluxum in "${resolvedDir}" must declare a valid plugin id`)
	}

	const inject = asStringArray(rawPluxum.inject, 'pluxum.inject')
	const optional = asStringArray(rawPluxum.optional, 'pluxum.optional')
	const provides =
		rawPluxum.provides === undefined || rawPluxum.provides === null
			? null
			: typeof rawPluxum.provides === 'string'
				? rawPluxum.provides
				: (() => {
						throw new TypeError(`Invalid pluxum.provides in "${resolvedDir}"`)
					})()

	const metadata: PluxumPackageMetadata = {
		id: rawPluxum.id,
		engine: typeof rawPluxum.engine === 'string' ? rawPluxum.engine : undefined,
		title: asStringRecord(rawPluxum.title),
		category: typeof rawPluxum.category === 'string' ? rawPluxum.category : undefined,
		inject,
		optional,
		provides,
		capabilities: asCapabilities(rawPluxum.capabilities),
		legacyExtId: typeof rawPluxum.legacyExtId === 'string' ? rawPluxum.legacyExtId : undefined,
		entry: typeof rawPluxum.entry === 'string' ? rawPluxum.entry : undefined,
	}

	const manifest: PluxumPackageManifest = {
		name,
		version,
		main: typeof pkg.main === 'string' ? pkg.main : undefined,
		module: typeof pkg.module === 'string' ? pkg.module : undefined,
		exports: toPlainObject(pkg.exports),
		pluxum: metadata,
	}

	const entryPath = resolveSafePath(resolvedDir, pickEntrySpecifier(pkg, metadata))

	const migrationsDir = resolve(resolvedDir, 'migrations')
	let entries: string[] = []
	try {
		entries = (await readdir(migrationsDir)).filter((file) => file.endsWith('.sql')).toSorted()
	} catch (error) {
		const code =
			typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
		if (code !== 'ENOENT') throw error
	}

	const migrations: MigrationFileReview[] = await Promise.all(
		entries.map(async (filename) => {
			const filePath = resolveSafePath(migrationsDir, filename)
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

	return {
		pluginDir: resolvedDir,
		entryPath,
		manifest,
		migrations,
	}
}

/**
 * Computes deterministic topological startup order across plugins, tracking missing
 * required dependencies (`inject`), optional service ordering, and dependency cycles.
 */
export function topoSortPlugins(descriptors: readonly PluginTopologyDescriptor[]): TopoSortResult {
	const byId = new Map<string, PluginTopologyDescriptor>()
	const providerByService = new Map<string, string>()
	const providersByService = new Map<string, string[]>()

	for (const desc of descriptors) {
		byId.set(desc.id, desc)
		if (desc.provides) {
			const list = providersByService.get(desc.provides) ?? []
			list.push(desc.id)
			providersByService.set(desc.provides, list)
			if (!providerByService.has(desc.provides)) {
				providerByService.set(desc.provides, desc.id)
			}
		}
	}

	const duplicateProviders: Record<string, readonly string[]> = {}
	for (const [service, ids] of providersByService) {
		if (ids.length > 1) {
			duplicateProviders[service] = ids
		}
	}

	const blocked = new Map<string, Set<string>>()
	let changed = true
	while (changed) {
		changed = false
		for (const desc of descriptors) {
			const missing = blocked.get(desc.id) ?? new Set<string>()
			for (const reqService of desc.inject ?? []) {
				const providerId = providerByService.get(reqService)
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
	const runnableIds: string[] = []
	for (const desc of descriptors) {
		const missing = blocked.get(desc.id)
		if (missing && missing.size > 0) {
			missingDependencies.push({
				pluginId: desc.id,
				missingServices: [...missing],
			})
		} else {
			runnableIds.push(desc.id)
		}
	}

	const inDegree = new Map<string, number>()
	const adjacency = new Map<string, Set<string>>()
	for (const id of runnableIds) {
		inDegree.set(id, 0)
		adjacency.set(id, new Set())
	}

	for (const id of runnableIds) {
		const desc = byId.get(id)
		if (!desc) continue
		const deps = [...(desc.inject ?? []), ...(desc.optional ?? [])]
		for (const service of deps) {
			const providerId = providerByService.get(service)
			if (!providerId || blocked.has(providerId)) continue
			if (providerId === id) {
				// Self-dependency counts as a cycle edge.
				const edges = adjacency.get(providerId)
				if (edges && !edges.has(id)) {
					edges.add(id)
					inDegree.set(id, (inDegree.get(id) ?? 0) + 1)
				}
				continue
			}
			const edges = adjacency.get(providerId)
			if (edges && !edges.has(id)) {
				edges.add(id)
				inDegree.set(id, (inDegree.get(id) ?? 0) + 1)
			}
		}
	}

	const queue: string[] = []
	for (const id of runnableIds) {
		if ((inDegree.get(id) ?? 0) === 0) queue.push(id)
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
	const cycles = runnableIds.filter((id) => !orderSet.has(id))

	return {
		order,
		missingDependencies,
		cycles,
		duplicateProviders,
	}
}
