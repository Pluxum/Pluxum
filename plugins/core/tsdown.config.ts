import { createPluginPackConfig } from '@pluxum/sdk/build'
import { defineConfig } from 'tsdown'

export default defineConfig(
	createPluginPackConfig({
		entry: { types: 'src/types.ts' },
		neverBundle: ['@pluxum/domain', 'lru-cache', 'marked', 'sanitize-html'],
	}),
)
