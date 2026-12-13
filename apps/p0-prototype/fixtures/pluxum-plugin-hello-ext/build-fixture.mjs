import { execFile } from 'node:child_process'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import { FRONTEND_SHARED_MODULES } from '@pluxum/sdk'
import { validatePluginCss } from '@pluxum/sdk/build'
import { compile, Polyfills } from 'tailwindcss'
import { build as viteBuild } from 'vite'

const execFileAsync = promisify(execFile)

const FIXTURE_DIR = import.meta.dirname
const APP_DIR = resolve(FIXTURE_DIR, '../..')
const WORKSPACE_ROOT = resolve(APP_DIR, '../..')
const VP_BIN = resolve(WORKSPACE_ROOT, 'node_modules/.bin/vp')
const TMP_BASE = resolve(WORKSPACE_ROOT, 'node_modules/.cache/tmp')
const TW_DIR = resolve(APP_DIR, 'node_modules/tailwindcss')

const WEB_EXTERNALS = [...FRONTEND_SHARED_MODULES, '@heroui/react']

function extractCssCandidates(source) {
	const found = new Set()
	const tokenMatches = source.matchAll(/["'`]([^"'`\n]{1,200})["'`]/g)
	for (const match of tokenMatches) {
		const raw = match[1]
		if (!raw) continue
		for (const token of raw.split(/\s+/)) {
			if (/^[a-z0-9:/[\]._-]+$/.test(token)) {
				found.add(token)
			}
		}
	}
	return [...found]
}

export async function buildHelloExternalFixture() {
	const distDir = resolve(FIXTURE_DIR, 'dist')
	const webDistDir = resolve(distDir, 'web')
	const tgzPath = resolve(FIXTURE_DIR, 'pluxum-plugin-hello-ext-0.1.0.tgz')

	await rm(distDir, { recursive: true, force: true })
	await rm(tgzPath, { force: true })
	await mkdir(webDistDir, { recursive: true })
	await mkdir(TMP_BASE, { recursive: true })

	// 1. Pack backend plugin server entry via vp pack + pluxumPackPlugin.
	await execFileAsync(VP_BIN, ['pack'], {
		cwd: FIXTURE_DIR,
		env: { ...process.env, TMPDIR: TMP_BASE },
	})

	// 2. Build client and SSR web bundles with all host frontend modules external.
	const entryPath = resolve(FIXTURE_DIR, 'src/web/entry.tsx')
	await viteBuild({
		configFile: false,
		mode: 'production',
		root: FIXTURE_DIR,
		logLevel: 'silent',
		oxc: {
			jsx: {
				runtime: 'automatic',
				development: false,
			},
		},
		build: {
			emptyOutDir: false,
			minify: false,
			outDir: webDistDir,
			lib: {
				entry: entryPath,
				formats: ['es'],
				fileName: () => 'client.mjs',
			},
			rolldownOptions: {
				external: WEB_EXTERNALS,
				output: {
					format: 'es',
					entryFileNames: 'client.mjs',
				},
			},
		},
	})

	await viteBuild({
		configFile: false,
		mode: 'production',
		root: FIXTURE_DIR,
		logLevel: 'silent',
		oxc: {
			jsx: {
				runtime: 'automatic',
				development: false,
			},
		},
		build: {
			emptyOutDir: false,
			minify: false,
			ssr: true,
			outDir: webDistDir,
			lib: {
				entry: entryPath,
				formats: ['es'],
				fileName: () => 'server.mjs',
			},
			rolldownOptions: {
				external: WEB_EXTERNALS,
				output: {
					format: 'es',
					entryFileNames: 'server.mjs',
				},
			},
		},
	})

	// 3. Build plugin CSS via Tailwind v4 into @layer plugin and validate strictly.
	const rawStyle = await readFile(resolve(FIXTURE_DIR, 'src/web/style.css'), 'utf8')
	const entrySource = await readFile(entryPath, 'utf8')
	const compiled = await compile(rawStyle, {
		base: APP_DIR,
		polyfills: Polyfills.None,
		loadStylesheet: async (id) => {
			if (id === 'tailwindcss/theme') {
				return {
					path: resolve(TW_DIR, 'theme.css'),
					base: TW_DIR,
					content: await readFile(resolve(TW_DIR, 'theme.css'), 'utf8'),
				}
			}
			if (id === 'tailwindcss/utilities') {
				return {
					path: resolve(TW_DIR, 'utilities.css'),
					base: TW_DIR,
					content: await readFile(resolve(TW_DIR, 'utilities.css'), 'utf8'),
				}
			}
			throw new Error(`Unexpected stylesheet import in external plugin CSS: ${id}`)
		},
	})
	const builtCss = compiled.build(extractCssCandidates(entrySource))
	const cssIssues = validatePluginCss(builtCss)
	if (cssIssues.length > 0) {
		throw new Error(`validatePluginCss failed:\n${JSON.stringify(cssIssues, null, 2)}`)
	}
	await writeFile(resolve(webDistDir, 'style.css'), `${builtCss.trimEnd()}\n`, 'utf8')

	// 4. Pack real .tgz archive with zero node_modules.
	await execFileAsync('tar', ['-czf', tgzPath, 'package.json', 'dist'], {
		cwd: FIXTURE_DIR,
	})

	return { distDir, tgzPath, css: builtCss }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)
if (isMain) {
	const result = await buildHelloExternalFixture()
	console.log(`Built hello-ext fixture: ${result.tgzPath}`)
}
