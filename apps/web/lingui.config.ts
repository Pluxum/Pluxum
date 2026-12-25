import { existsSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from '@lingui/conf'
import { formatter } from '@lingui/format-po'
import { DEFAULT_LOCALE, LOCALE_IDS } from '../../packages/domain/src/locales.ts'

// Frontend plugin code lives in `web` folders under `plugins/<package>/src`: `src/web` or, in a
// package that merges several features, `src/<feature>/web`. Scan only each plugin's `src` folder
// (avoiding `node_modules` and `dist`), so moving a folder inside a package needs no change here.
const PLUGINS = fileURLToPath(new URL('../../plugins/', import.meta.url))
const pluginWebDirs = readdirSync(PLUGINS, { withFileTypes: true })
	.filter((entry) => entry.isDirectory())
	.map((entry) => join(PLUGINS, entry.name, 'src'))
	.filter((srcDir) => existsSync(srcDir))
	.flatMap((srcDir) => readdirSync(srcDir, { recursive: true, withFileTypes: true }))
	.filter((entry) => entry.isDirectory() && entry.name === 'web')
	.map((entry) => relative(PLUGINS, join(entry.parentPath, entry.name)))
	// A `web` folder inside another one is already covered.
	.filter((path, _index, all) => !all.some((other) => path.startsWith(`${other}/`)))
	.toSorted()
	.map((path) => `<rootDir>/../../plugins/${path}`)

// Source strings are written in Chinese: the message id IS the zh-CN text, so zh-CN needs no
// translation file content and an untranslated message in any locale falls back to Chinese.
export default defineConfig({
	sourceLocale: DEFAULT_LOCALE,
	locales: [...LOCALE_IDS],
	catalogs: [
		{
			path: '<rootDir>/app/locales/{locale}',
			include: [
				'<rootDir>/app',
				'<rootDir>/../../packages/ui/src',
				'<rootDir>/../../plugins/*/src/web.tsx',
				...pluginWebDirs,
			],
		},
	],
	format: formatter({ lineNumbers: false }),
})
