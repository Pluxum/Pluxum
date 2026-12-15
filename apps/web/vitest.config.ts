import { readFileSync } from 'node:fs'
import { lingui } from '@lingui/vite-plugin'
import { pluxumWebPluginsVite } from '@pluxum/runtime/web'
import babel from '@rolldown/plugin-babel'
import { defineConfig } from 'vitest/config'

// The same built-in plugin packages vite.config.ts scans for `./web` entries.
const manifest: { dependencies?: Record<string, string> } = JSON.parse(
	readFileSync(new URL('./package.json', import.meta.url), 'utf8'),
)
const BUILT_IN_PLUGINS = Object.keys(manifest.dependencies ?? {}).filter(
	(id) => id.startsWith('@pluxum/') && !/^@pluxum\/(?:domain|runtime|sdk|ui)$/.test(id),
)

// Plain Vitest for the frontend's own logic. Only the Markdown round trip needs a DOM (the editor
// is built on ProseMirror), which happy-dom provides without a browser.
export default defineConfig({
	// The same Lingui macro pipeline as vite.config.ts, for tests that import translated modules.
	plugins: [
		pluxumWebPluginsVite({ packages: BUILT_IN_PLUGINS }),
		lingui(),
		babel({ plugins: ['@lingui/babel-plugin-lingui-macro'] }),
	],
	test: {
		environment: 'happy-dom',
		include: ['tests/**/*.test.{ts,tsx}'],
		passWithNoTests: false,
	},
})
