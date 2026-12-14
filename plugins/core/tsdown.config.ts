import { createPluginPackConfig } from '@pluxum/sdk/build'
import { defineConfig } from 'vite-plus/pack'

export default defineConfig(
	createPluginPackConfig({
		entry: { types: 'src/types.ts' },
		neverBundle: ['@pluxum/domain', 'lru-cache', 'marked', 'sanitize-html'],
	}),
)
