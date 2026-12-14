import { readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const dependencyFields = [
	'dependencies',
	'devDependencies',
	'optionalDependencies',
	'peerDependencies',
]
const errors = []

const rootManifest = await readJson(resolve(root, 'package.json'))
if (rootManifest.workspaces !== undefined) {
	errors.push(
		'package.json#workspaces duplicates pnpm-workspace.yaml; keep one workspace authority',
	)
}
if (Object.keys(rootManifest.dependencies ?? {}).length > 0) {
	errors.push('the root package must not own runtime dependencies; declare them in each consumer')
}

const workspaceSource = await readFile(resolve(root, 'pnpm-workspace.yaml'), 'utf8')
for (const pattern of ['packages/*', 'plugins/*']) {
	if (!workspaceSource.includes(`- ${pattern}`)) errors.push(`workspace is missing ${pattern}`)
}
if ((await isDirectory(resolve(root, 'apps'))) && !workspaceSource.includes('- apps/*')) {
	errors.push('workspace is missing apps/*')
}
if (await isDirectory(resolve(root, 'projects'))) {
	for (const pattern of ['projects/*']) {
		if (!workspaceSource.includes(`- ${pattern}`)) errors.push(`workspace is missing ${pattern}`)
	}
}

const catalogEntries = parseCatalogEntries(workspaceSource)
if (catalogEntries.size === 0) errors.push('pnpm-workspace.yaml must define catalogs')

const projectRoots = await childDirectories(resolve(root, 'projects'))
const packageContainers = [resolve(root, 'apps'), resolve(root, 'packages')]
const packageContainerChildren = await Promise.all(packageContainers.map(childDirectories))
const pluginRoots = await childDirectories(resolve(root, 'plugins'))
const pluginPackageRoots = await Promise.all(
	pluginRoots.map(async (directory) =>
		(await isFile(resolve(directory, 'package.json'))) ? [directory] : childDirectories(directory),
	),
)
const candidateRoots = [
	...projectRoots,
	...packageContainerChildren.flat(),
	...pluginPackageRoots.flat(),
]
const candidatePackageRoots = await Promise.all(
	candidateRoots.map(async (directory) => {
		const hasManifest = await isFile(resolve(directory, 'package.json'))
		return hasManifest ? directory : undefined
	}),
)
const packageRoots = [root, ...candidatePackageRoots.filter(Boolean)]

const packageManifests = await Promise.all(
	packageRoots.map(async (packageRoot) => {
		const manifestPath = resolve(packageRoot, 'package.json')
		return { manifestPath, manifest: await readJson(manifestPath) }
	}),
)
const workspacePackageNames = new Set(
	packageManifests.map(({ manifest }) => manifest.name).filter(Boolean),
)
for (const { manifestPath, manifest } of packageManifests) {
	for (const field of dependencyFields) {
		for (const [name, specifier] of Object.entries(manifest[field] ?? {})) {
			if (name.startsWith('@pluxel/')) {
				errors.push(`${relative(manifestPath)}: ${field}.${name} must not depend on @pluxel/*`)
			}
			// A `*-peer` catalog holds published peer ranges only; installs use the main catalog.
			const catalogNames = (catalogEntries.get(name) ?? []).filter(
				(catalogName) => field === 'peerDependencies' || !isPeerCatalog(catalogName),
			)
			const expected = catalogNames.map(catalogSpecifier)
			if (expected.length > 0 && !expected.includes(specifier)) {
				errors.push(`${relative(manifestPath)}: ${field}.${name} must use ${expected.join(' or ')}`)
			}
			if (!catalogEntries.has(name) && !workspacePackageNames.has(name)) {
				errors.push(`${relative(manifestPath)}: ${field}.${name} must be governed by a catalog`)
			}
		}
	}
}

const reusablePackageRoots = (await childDirectories(resolve(root, 'packages'))).flat()
const reusablePackageSources = await Promise.all(
	reusablePackageRoots.map(async (packageRoot) => ({
		packageRoot,
		sources: await sourceContents(resolve(packageRoot, 'src')),
	})),
)
for (const { packageRoot, sources } of reusablePackageSources) {
	const rel = relative(packageRoot)
	if (/^\s*@Plugin\s*\(\s*\{/m.test(sources)) {
		errors.push(`${rel} declares a legacy @Plugin; move it to plugins/ or an app fixture`)
	}
	if (
		rel !== 'packages/sdk' &&
		rel !== 'packages/runtime' &&
		/\bextends\s+definePlugin\s*\(/.test(sources)
	) {
		errors.push(`${rel} declares a concrete plugin; move it to plugins/ or an app fixture`)
	}
}

const legacyFiles = await Promise.all(
	pluginPackageRoots.flat().flatMap((pluginRoot) =>
		['src/workbench.ts', 'src/workbench.md'].map(async (legacyFile) => {
			const fullPath = resolve(pluginRoot, legacyFile)
			return (await isFile(fullPath)) ? fullPath : undefined
		}),
	),
)
for (const legacyFile of legacyFiles.filter(Boolean)) {
	errors.push(`${relative(legacyFile)} is a legacy Workbench file`)
}

if (errors.length > 0) {
	console.error(`Workspace governance failed:\n- ${errors.join('\n- ')}`)
	process.exitCode = 1
} else {
	console.info(`Workspace governance passed for ${packageRoots.length} package roots`)
}

function parseCatalogEntries(source) {
	const entries = new Map()
	let section
	let catalogName
	for (const line of source.split(/\r?\n/)) {
		if (line === 'catalog:') {
			section = 'catalog'
			catalogName = 'default'
			continue
		}
		if (line === 'catalogs:') {
			section = 'catalogs'
			catalogName = undefined
			continue
		}
		if (!section) continue
		if (line !== '' && !line.startsWith('  ')) {
			section = undefined
			catalogName = undefined
			continue
		}
		if (section === 'catalogs') {
			const group = line.match(/^  ([^:'"\s]+):\s*$/)
			if (group) {
				catalogName = group[1]
				continue
			}
		}
		const indentation = section === 'catalog' ? '  ' : '    '
		const match = line.match(new RegExp(`^${indentation}(?:'([^']+)'|"([^"]+)"|([^:]+)):\\s`))
		const packageName = match?.[1] ?? match?.[2] ?? match?.[3]
		if (packageName && catalogName) {
			// The same package may sit in a main catalog and a `*-peer` one, never in two main ones.
			const names = entries.get(packageName) ?? []
			const clash = names.find((name) => !isPeerCatalog(name) && !isPeerCatalog(catalogName))
			if (clash || names.includes(catalogName)) {
				throw new Error(
					`duplicate catalog entry: ${packageName} (${clash ?? catalogName}, ${catalogName})`,
				)
			}
			entries.set(packageName, [...names, catalogName])
		}
	}
	return entries
}

function isPeerCatalog(name) {
	return name.endsWith('-peer')
}

function catalogSpecifier(name) {
	return name === 'default' ? 'catalog:' : `catalog:${name}`
}

async function childDirectories(directory) {
	try {
		const entries = await readdir(directory, { withFileTypes: true })
		return entries
			.filter((entry) => entry.isDirectory())
			.map((entry) => resolve(directory, entry.name))
	} catch (error) {
		if (error?.code === 'ENOENT') return []
		throw error
	}
}

async function sourceContents(directory) {
	const entries = await childDirectoriesAndFiles(directory)
	const fragments = await Promise.all(
		entries.map(async (entry) => {
			if (entry.kind === 'directory') return sourceContents(entry.path)
			if (
				/\.[cm]?[jt]sx?$/.test(entry.path) &&
				!/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(entry.path)
			) {
				return readFile(entry.path, 'utf8')
			}
			return ''
		}),
	)
	return fragments.join('')
}

async function childDirectoriesAndFiles(directory) {
	try {
		const entries = await readdir(directory, { withFileTypes: true })
		return entries.map((entry) => ({
			kind: entry.isDirectory() ? 'directory' : 'file',
			path: resolve(directory, entry.name),
		}))
	} catch (error) {
		if (error?.code === 'ENOENT') return []
		throw error
	}
}

async function isDirectory(path) {
	const siblings = await childDirectories(resolve(path, '..'))
	return siblings.includes(path)
}

async function isFile(path) {
	try {
		await readFile(path)
		return true
	} catch (error) {
		if (error?.code === 'ENOENT' || error?.code === 'EISDIR') return false
		throw error
	}
}

async function readJson(path) {
	return JSON.parse(await readFile(path, 'utf8'))
}

function relative(path) {
	return path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path
}
