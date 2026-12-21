import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'
import { Parser } from 'tar'
import { runSequential } from '../internal.ts'
import { PluginInstallError } from './errors.ts'

const gunzipAsync = promisify(gunzip)

export interface PluginArchiveLimits {
	/** Largest compressed tarball to download. */
	readonly maxArchiveBytes: number
	/** Largest decompressed tar stream, which bounds the total size of all files too. */
	readonly maxUnpackedBytes: number
	readonly maxFiles: number
}

export const DEFAULT_PLUGIN_ARCHIVE_LIMITS: PluginArchiveLimits = {
	maxArchiveBytes: 16 * 1024 * 1024,
	maxUnpackedBytes: 64 * 1024 * 1024,
	maxFiles: 2000,
}

interface ArchiveFile {
	readonly path: string
	readonly chunks: Uint8Array[]
}

const FILE_TYPES: ReadonlySet<string> = new Set(['File', 'OldFile', 'ContiguousFile'])
const MAX_PATH_LENGTH = 512

function reject(message: string, details?: Readonly<Record<string, unknown>>): PluginInstallError {
	return new PluginInstallError('ARCHIVE_REJECTED', message, details)
}

const CONTROL_CHARACTER_RE = /\p{Cc}/u

/** Splits an entry path and drops its first segment (`package/` in npm tarballs). */
function entrySegments(path: string): string[] {
	if (
		path.length > MAX_PATH_LENGTH ||
		path.startsWith('/') ||
		path.includes('\\') ||
		/^[A-Za-z]:/.test(path) ||
		CONTROL_CHARACTER_RE.test(path)
	) {
		throw reject(`Plugin archive has an unsafe entry path "${path}"`, { path })
	}
	const segments = path.replace(/\/$/, '').split('/')
	if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
		throw reject(`Plugin archive has an unsafe entry path "${path}"`, { path })
	}
	return segments.slice(1)
}

async function decompress(archive: Uint8Array, limits: PluginArchiveLimits): Promise<Uint8Array> {
	try {
		return await gunzipAsync(archive, { maxOutputLength: limits.maxUnpackedBytes })
	} catch (error) {
		if (error instanceof RangeError) {
			throw new PluginInstallError(
				'ARCHIVE_TOO_LARGE',
				`Plugin archive unpacks to more than ${limits.maxUnpackedBytes} bytes`,
				{ maxUnpackedBytes: limits.maxUnpackedBytes },
				{ cause: error },
			)
		}
		throw new PluginInstallError(
			'ARCHIVE_REJECTED',
			'Plugin archive is not a valid gzip file',
			undefined,
			{ cause: error },
		)
	}
}

/**
 * Reads every entry before anything is written, so a refused archive leaves no files behind.
 * Only regular files and directories pass; two names that differ by case alone are refused because
 * they would be one file on some disks.
 */
function readArchive(tarball: Uint8Array, limits: PluginArchiveLimits): ArchiveFile[] {
	const parser = new Parser({ strict: true })
	parser.push(tarball)
	parser.end()

	const files: ArchiveFile[] = []
	const taken = new Map<string, 'file' | 'directory'>()
	let current: ArchiveFile | undefined

	const claimDirectories = (segments: readonly string[], original: string): void => {
		for (let depth = 1; depth <= segments.length; depth += 1) {
			const key = segments.slice(0, depth).join('/').toLowerCase()
			if (taken.get(key) === 'file') {
				throw reject(`Plugin archive uses "${original}" as both a file and a directory`)
			}
			taken.set(key, 'directory')
		}
	}

	for (let event = parser.next(); event !== undefined; event = parser.next()) {
		if (event.type === 'body') {
			current?.chunks.push(event.data)
			continue
		}
		if (event.type !== 'entry') {
			current = undefined
			continue
		}
		const { entry } = event
		current = undefined
		const isFile = FILE_TYPES.has(entry.type)
		if (entry.ignore || (!isFile && entry.type !== 'Directory')) {
			throw reject(`Plugin archive has a forbidden ${entry.type} entry "${entry.path}"`, {
				path: entry.path,
				type: entry.type,
			})
		}
		const segments = entrySegments(entry.path)
		if (!isFile) {
			claimDirectories(segments, entry.path)
			continue
		}
		if (segments.length === 0) {
			throw reject(`Plugin archive has a file outside its package directory: "${entry.path}"`)
		}
		const path = segments.join('/')
		if (path.toLowerCase().endsWith('.node')) {
			throw reject(`Plugin archive has a native addon "${path}"; only JavaScript is allowed`, {
				path,
			})
		}
		claimDirectories(segments.slice(0, -1), path)
		if (taken.has(path.toLowerCase())) {
			throw reject(`Plugin archive has more than one entry for "${path}"`, { path })
		}
		taken.set(path.toLowerCase(), 'file')
		current = { path, chunks: [] }
		files.push(current)
		if (files.length > limits.maxFiles) {
			throw new PluginInstallError(
				'ARCHIVE_TOO_LARGE',
				`Plugin archive has more than ${limits.maxFiles} files`,
				{ maxFiles: limits.maxFiles },
			)
		}
	}
	return files
}

/**
 * Unpacks an npm tarball into the new directory `destDir`. Ownership, permission bits, and links
 * from the archive are never applied.
 */
export async function unpackPluginArchive(
	archive: Uint8Array,
	destDir: string,
	limits: PluginArchiveLimits = DEFAULT_PLUGIN_ARCHIVE_LIMITS,
): Promise<void> {
	const tarball = await decompress(archive, limits)
	let files: ArchiveFile[]
	try {
		files = readArchive(tarball, limits)
	} catch (error) {
		if (error instanceof PluginInstallError) throw error
		throw new PluginInstallError(
			'ARCHIVE_REJECTED',
			`Plugin archive is not a valid tar file: ${error instanceof Error ? error.message : String(error)}`,
			undefined,
			{ cause: error },
		)
	}
	await mkdir(destDir, { recursive: true, mode: 0o755 })
	await runSequential(files, async (file) => {
		const target = resolve(destDir, file.path)
		await mkdir(dirname(target), { recursive: true, mode: 0o755 })
		await writeFile(target, Buffer.concat(file.chunks), { flag: 'wx', mode: 0o644 })
	})
}
