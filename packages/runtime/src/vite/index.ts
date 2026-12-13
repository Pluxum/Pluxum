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

function collectFilesRecursive(dirPath: string, target: Set<string>): void {
	let entries
	try {
		entries = readdirSync(dirPath, { withFileTypes: true })
	} catch {
		return
	}
	for (const entry of entries) {
		const fullPath = resolve(dirPath, entry.name)
		if (entry.isDirectory()) {
			collectFilesRecursive(fullPath, target)
		} else {
			target.add(fullPath)
		}
	}
}

function snapshotFiles(dirs: readonly string[]): Set<string> {
	const files = new Set<string>()
	for (const dir of dirs) {
		collectFilesRecursive(dir, files)
	}
	return files
}

function invalidateDirInSsrGraph(server: ViteDevServer, rootDir: string): void {
	const ssrEnv = server.environments.ssr
	if (ssrEnv) {
		for (const mod of ssrEnv.moduleGraph.idToModuleMap.values()) {
			if (mod.file && isInsideDir(mod.file, rootDir)) {
				ssrEnv.moduleGraph.invalidateModule(mod)
			}
		}
	}

	for (const mod of server.moduleGraph.idToModuleMap.values()) {
		if (mod.file && isInsideDir(mod.file, rootDir)) {
			server.moduleGraph.invalidateModule(mod)
		}
	}
}

async function loadPluginModuleViaVite(server: ViteDevServer, entryFile: string): Promise<unknown> {
	return server.ssrLoadModule(resolve(entryFile))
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
			if (isMigration && plugin.migrationsDir) {
				try {
					if (options.runMigrations) {
						await options.runMigrations(plugin.id, plugin.migrationsDir)
					}
					invalidateDirInSsrGraph(server, plugin.rootDir)
					const nextMod = await loadPluginModuleViaVite(server, plugin.entryFile)
					await runtime.reloadModule(plugin.id, nextMod)
					const state = runtime.getState(plugin.id)
					options.onReload?.({
						pluginId: plugin.id,
						kind: 'migration',
						status: state?.status ?? 'running',
						epoch: runtime.getEpoch(),
						error: state?.error,
					})
				} catch (error) {
					const err = error instanceof Error ? error : new Error(String(error))
					await runtime.setPluginFailed(plugin.id, err)
					options.onReload?.({
						pluginId: plugin.id,
						kind: 'migration',
						status: 'failed',
						epoch: runtime.getEpoch(),
						error: err,
					})
				}
				return
			}

			try {
				invalidateDirInSsrGraph(server, plugin.rootDir)
				const nextMod = await loadPluginModuleViaVite(server, plugin.entryFile)
				await runtime.reloadModule(plugin.id, nextMod)
				const state = runtime.getState(plugin.id)
				options.onReload?.({
					pluginId: plugin.id,
					kind: 'source',
					status: state?.status ?? 'running',
					epoch: runtime.getEpoch(),
					error: state?.error,
				})
			} catch (error) {
				const err = error instanceof Error ? error : new Error(String(error))
				await runtime.setPluginFailed(plugin.id, err)
				options.onReload?.({
					pluginId: plugin.id,
					kind: 'source',
					status: 'failed',
					epoch: runtime.getEpoch(),
					error: err,
				})
			}
		})
	}

	return {
		name: 'pluxum:runtime-hmr',
		apply: 'serve',
		config() {
			return {
				server: {
					fs: {
						allow: normalizedPlugins.flatMap((plugin) =>
							plugin.migrationsDir ? [plugin.rootDir, plugin.migrationsDir] : [plugin.rootDir],
						),
					},
				},
			}
		},
		configureServer(server) {
			const watchPaths = normalizedPlugins.flatMap((plugin) =>
				plugin.migrationsDir ? [plugin.rootDir, plugin.migrationsDir] : [plugin.rootDir],
			)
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
