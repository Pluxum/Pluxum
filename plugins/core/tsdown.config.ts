import { createPluginPackConfig } from '@pluxum/sdk/build'
import { defineConfig } from 'tsdown'

export default defineConfig(
	createPluginPackConfig({
		entry: { types: 'src/types.ts' },
		neverBundle: [
			'@dicebear/core',
			'@dicebear/styles',
			'@hono/standard-validator',
			'@pluxum/domain',
			'@pluxum/runtime',
			'@standard-schema/spec',
			'@takumi-rs/core',
			'hono',
			'jose',
			'lru-cache',
			'marked',
			'sanitize-html',
		],
	}),
)
