import { createPluginPackConfig } from '@pluxum/sdk/build'
import { defineConfig } from 'tsdown'

export default defineConfig(
	createPluginPackConfig({
		entry: { types: 'src/types.ts' },
		neverBundle: [
			'@hono/standard-validator',
			'@pluxum/domain',
			'@pluxum/runtime',
			'@standard-schema/spec',
			'hono',
			'jose',
			'lru-cache',
			'marked',
			'sanitize-html',
		],
	}),
)
