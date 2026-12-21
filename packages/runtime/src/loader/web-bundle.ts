import { createHash } from 'node:crypto'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { z } from 'zod'
import { isEnoent, runSequential } from '../internal.ts'

/** Where a plugin package keeps its frontend, relative to the package root. */
export const PLUGIN_WEB_DIR = 'dist/web'
export const PLUGIN_WEB_CLIENT = 'client.mjs'
const PLUGIN_WEB_SERVER = 'server.mjs'
export const PLUGIN_WEB_STYLE = 'style.css'
const PLUGIN_LOCALES_DIR = 'dist/locales'
const LOCALE_FILE_RE = /^([A-Za-z]{2,3}(?:-[A-Za-z0-9]+)*)\.json$/

/** A compiled Lingui catalog: message ID to text, or to its compiled parts. */
export type PluginMessages = Readonly<Record<string, string | readonly unknown[]>>

/** The frontend files of an unpacked plugin. */
export interface PluginWebBundle {
	readonly dir: string
	/** Changes with any byte of the frontend, so its URLs can be cached forever. */
	readonly mountId: string
	/** What the server renders with: `server.mjs`, or `client.mjs` when the plugin ships one build. */
	readonly serverPath: string
	readonly hasStyle: boolean
	/** Compiled catalogs by locale. */
	readonly messages: Readonly<Record<string, PluginMessages>>
}

const Messages = z.record(z.string(), z.union([z.string(), z.array(z.unknown())]))
// `lingui compile --namespace json` wraps the catalog in `messages`.
const Catalog = z.union([z.object({ messages: Messages }).transform((v) => v.messages), Messages])

async function listFiles(dir: string, prefix = ''): Promise<string[]> {
	const entries = await readdir(resolve(dir, prefix), { withFileTypes: true }).catch(
		(error: unknown) => {
			if (isEnoent(error)) return []
			throw error
		},
	)
	const nested = await Promise.all(
		entries.map(async (entry) => {
			const path = `${prefix}${entry.name}`
			if (entry.isDirectory()) return listFiles(dir, `${path}/`)
			if (entry.isFile()) return [path]
			throw new Error(`Plugin frontend holds a link or special file: "${path}"`)
		}),
	)
	return nested.flat().toSorted()
}

/** `dist`, `dist/web` and `dist/locales` must be real directories: files below them get served. */
async function assertNoLinks(pluginDir: string): Promise<void> {
	await runSequential(['dist', PLUGIN_WEB_DIR, PLUGIN_LOCALES_DIR], async (path) => {
		const info = await lstat(resolve(pluginDir, path)).catch((error: unknown) => {
			if (isEnoent(error)) return null
			throw error
		})
		if (info?.isSymbolicLink()) throw new Error(`Plugin directory "${path}" is a symlink`)
	})
}

async function readMessages(pluginDir: string): Promise<Record<string, PluginMessages>> {
	const dir = resolve(pluginDir, PLUGIN_LOCALES_DIR)
	const catalogs = await Promise.all(
		(await listFiles(dir)).map(async (file) => {
			const locale = LOCALE_FILE_RE.exec(file)?.[1]
			if (locale === undefined) return []
			const parsed = Catalog.safeParse(JSON.parse(await readFile(resolve(dir, file), 'utf8')))
			if (!parsed.success) {
				throw new TypeError(`"${PLUGIN_LOCALES_DIR}/${file}" is not a compiled Lingui catalog`)
			}
			return [[locale, parsed.data] as const]
		}),
	)
	return Object.fromEntries(catalogs.flat())
}

/** Reads which frontend a plugin ships; null when it has none. Runs none of its code. */
export async function readPluginWebBundle(
	pluginDir: string,
	pluginId: string,
): Promise<PluginWebBundle | null> {
	await assertNoLinks(pluginDir)
	const dir = resolve(pluginDir, PLUGIN_WEB_DIR)
	const files = await listFiles(dir)
	if (files.length === 0) return null
	if (!files.includes(PLUGIN_WEB_CLIENT)) {
		throw new Error(`"${PLUGIN_WEB_DIR}" has no ${PLUGIN_WEB_CLIENT}`)
	}
	const hash = createHash('sha256')
	await runSequential(files, async (file) => {
		const content = await readFile(resolve(dir, file))
		hash.update(JSON.stringify([file, content.byteLength]))
		hash.update(content)
	})
	return {
		dir,
		mountId: `${pluginId}-${hash.digest('hex').slice(0, 16)}`,
		serverPath: resolve(
			dir,
			files.includes(PLUGIN_WEB_SERVER) ? PLUGIN_WEB_SERVER : PLUGIN_WEB_CLIENT,
		),
		hasStyle: files.includes(PLUGIN_WEB_STYLE),
		messages: await readMessages(pluginDir),
	}
}
