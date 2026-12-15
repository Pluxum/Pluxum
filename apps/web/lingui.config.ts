import { existsSync, readdirSync } from 'node:fs'
import { defineConfig } from '@lingui/conf'
import { formatter } from '@lingui/format-po'

// Frontend plugin code lives in `plugins/<id>/src/web`; the host extracts its messages too, so
// moving a slot folder into its plugin package needs no change here.
const PLUGINS = new URL('../../plugins/', import.meta.url)
const pluginWebDirs = readdirSync(PLUGINS)
	.filter((id) => existsSync(new URL(`${id}/src/web`, PLUGINS)))
	.toSorted()
	.map((id) => `<rootDir>/../../plugins/${id}/src/web`)

// Source strings are written in Chinese: the message id IS the zh-CN text, so zh-CN needs no
// translation file content and an untranslated message in any locale falls back to Chinese.
export default defineConfig({
	sourceLocale: 'zh-CN',
	locales: ['zh-CN', 'en'],
	catalogs: [
		{
			path: '<rootDir>/app/locales/{locale}',
			include: ['<rootDir>/app', '<rootDir>/../../packages/ui/src', ...pluginWebDirs],
		},
	],
	format: formatter({ lineNumbers: false }),
})
