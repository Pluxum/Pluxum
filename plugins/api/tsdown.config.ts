import { createPluginPackConfig } from '@pluxum/sdk/build'
import { defineConfig } from 'vite-plus/pack'

export default defineConfig(
	createPluginPackConfig({
		neverBundle: [
			'@pluxum/domain',
			'@pluxum/core',
			'@pluxum/auth',
			'@pluxum/runtime',
			'@hono/standard-validator',
			'@standard-schema/spec',
			'hono',
		],
	}),
)
