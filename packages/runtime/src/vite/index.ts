import { readdirSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import type { Plugin as VitePlugin, ViteDevServer } from 'vite'
import type { PluxumRuntime, PluginStatus } from '../lifecycle/container.ts'

const DEV_SINGLETON_SYMBOL = Symbol.for('pluxum.runtime.dev')

function getDevSingletonMap(): Map<string, unknown> {
	const existing = Reflect.get(globalThis, DEV_SINGLETON_SYMBOL)
	if (existing instanceof Map) {
		return existing
	}
	const map = new Map<string, unknown>()
	Reflect.set(globalThis, DEV_SINGLETON_SYMBOL, map)
	return map
}

/**
 * Returns a persistent singleton scoped to the Node process across Vite HMR reloads
 * (for DB pools, Redis connections, and the `PluxumRuntime` container itself).
 */
export function getOrCreateDevSingleton<T>(key: string, factory: () => T): T {
	const store = getDevSingletonMap()
	if (store.has(key)) {
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- process-wide dev singleton registry keyed by caller
		return store.get(key) as T
	}
	const created = factory()
	store.set(key, created)
	return created
}

export interface WatchedDevPlugin {
	readonly id: string
	readonly rootDir: string
	readonly entryFile: string
	readonly migrationsDir?: string
}

export interface PluxumRuntimeReloadEvent {
	readonly pluginId: string
	readonly kind: 'source' | 'migration'
	readonly status: PluginStatus
	readonly epoch: number
	readonly error?: Error
}

export interface PluxumRuntimeViteOptions {
	readonly runtime: PluxumRuntime | (() => PluxumRuntime)
	readonly plugins: readonly WatchedDevPlugin[]
	readonly runMigrations?: (pluginId: string, migrationsDir: string) => Promise<void>
	readonly onReload?: (event: PluxumRuntimeReloadEvent) => void
}

function isInsideDir(filePath: string, dirPath: string): boolean {
	const absFile = resolve(filePath)
	const absDir = resolve(dirPath)
	return absFile === absDir || absFile.startsWith(`${absDir}${sep}`)
}

function snapshotFiles(dirs: readonly string[]): Set<string> {
	const files = new Set<string>()
	for (const dir of dirs) {
		try {
			for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
				if (!entry.isDirectory()) files.add(resolve(entry.parentPath, entry.name))
			}
		} catch {}
	}
	return files
}

function invalidateGraph<TNode extends { readonly file?: string | null }>(
	graph: { idToModuleMap: Map<string, TNode>; invalidateModule(mod: TNode): void } | undefined,
	rootDir: string,
): void {
	if (!graph) return
	for (const mod of graph.idToModuleMap.values()) {
		if (mod.file && isInsideDir(mod.file, rootDir)) graph.invalidateModule(mod)
	}
}

function invalidateDirInSsrGraph(server: ViteDevServer, rootDir: string): void {
	invalidateGraph(server.environments.ssr?.moduleGraph, rootDir)
	invalidateGraph(server.moduleGraph, rootDir)
}

/**
 * Vite dev plugin that handles single-process backend plugin HMR and migration validation:
 * - Source edits invalidate Vite's SSR module graph and reload the plugin + dependents (`inject` & `optional`).
 * - Migration SQL edits execute migrations before reload; failures mark the plugin `'failed'` without crashing the server.
 */
export function pluxumRuntimeVite(options: PluxumRuntimeViteOptions): VitePlugin {
	const normalizedPlugins = options.plugins.map((plugin) => ({
		id: plugin.id,
		rootDir: resolve(plugin.rootDir),
		entryFile: resolve(plugin.entryFile),
		migrationsDir: plugin.migrationsDir ? resolve(plugin.migrationsDir) : undefined,
	}))

	const resolveRuntime = (): PluxumRuntime =>
		typeof options.runtime === 'function' ? options.runtime() : options.runtime

	const queues = new Map<string, Promise<void>>()

	const enqueue = (pluginId: string, task: () => Promise<void>): void => {
		const prev = queues.get(pluginId) ?? Promise.resolve()
		const next = prev.then(task, task).finally(() => {
			if (queues.get(pluginId) === next) {
				queues.delete(pluginId)
			}
		})
		queues.set(pluginId, next)
	}

	const handleFileChange = (server: ViteDevServer, filePath: string): void => {
		const absPath = resolve(filePath)
		const plugin = normalizedPlugins.find(
			(candidate) =>
				absPath === candidate.entryFile ||
				isInsideDir(absPath, candidate.rootDir) ||
				(candidate.migrationsDir !== undefined && isInsideDir(absPath, candidate.migrationsDir)),
		)
		if (!plugin) return

		const isMigration =
			plugin.migrationsDir !== undefined &&
			isInsideDir(absPath, plugin.migrationsDir) &&
			absPath.endsWith('.sql')

		if (!isMigration && !/\.[cm]?[jt]sx?$/.test(absPath)) {
			return
		}

		enqueue(plugin.id, async () => {
			const runtime = resolveRuntime()
			let failure: Error | undefined
			try {
				if (isMigration && plugin.migrationsDir) {
					await options.runMigrations?.(plugin.id, plugin.migrationsDir)
				}
				invalidateDirInSsrGraph(server, plugin.rootDir)
				const nextMod: unknown = await server.ssrLoadModule(plugin.entryFile)
				await runtime.reloadModule(plugin.id, nextMod)
			} catch (error) {
				failure = error instanceof Error ? error : new Error(String(error))
				await runtime.setPluginFailed(plugin.id, failure)
			}
			const state = runtime.getState(plugin.id)
			options.onReload?.({
				pluginId: plugin.id,
				kind: isMigration ? 'migration' : 'source',
				status: state?.status ?? 'running',
				epoch: runtime.getEpoch(),
				error: state?.error ?? failure,
			})
		})
	}

	const watchPaths = normalizedPlugins.flatMap((plugin) =>
		plugin.migrationsDir ? [plugin.rootDir, plugin.migrationsDir] : [plugin.rootDir],
	)

	return {
		name: 'pluxum:runtime-hmr',
		apply: 'serve',
		config() {
			return { server: { fs: { allow: watchPaths } } }
		},
		configureServer(server) {
			const initialFiles = snapshotFiles(watchPaths)
			if (watchPaths.length > 0) {
				server.watcher.add(watchPaths)
			}

			server.watcher.on('change', (filePath) => {
				handleFileChange(server, filePath)
			})
			server.watcher.on('add', (filePath) => {
				const absPath = resolve(filePath)
				if (initialFiles.has(absPath)) {
					initialFiles.delete(absPath)
					return
				}
				handleFileChange(server, absPath)
			})
			server.watcher.on('unlink', (filePath) => {
				initialFiles.delete(resolve(filePath))
			})
		},
	}
}
