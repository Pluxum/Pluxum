import { readFileSync } from 'node:fs'
import { lingui } from '@lingui/vite-plugin'
import { pluxumWebPluginsVite } from '@pluxum/runtime/web'
import { defineConfig } from 'vitest/config'

// The same built-in plugin packages vite.config.ts scans for `./web` entries.
const manifest: { dependencies?: Record<string, string> } = JSON.parse(
	readFileSync(new URL('./package.json', import.meta.url), 'utf8'),
)
const BUILT_IN_PLUGINS = Object.keys(manifest.dependencies ?? {}).filter(
	(id) => id.startsWith('@pluxum/') && !/^@pluxum\/(?:domain|runtime|sdk|ui)$/.test(id),
)

export default defineConfig({
	plugins: [
		pluxumWebPluginsVite({ packages: BUILT_IN_PLUGINS, root: import.meta.dirname }),
		lingui({ cwd: import.meta.dirname, macroTransform: true }),
	],
	test: {
		environment: 'happy-dom',
		include: ['tests/**/*.test.{ts,tsx}'],
		passWithNoTests: false,
	},
})
