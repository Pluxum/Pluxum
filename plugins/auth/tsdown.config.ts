import { createPluginPackConfig } from '@pluxum/sdk/build'
import { defineConfig } from 'tsdown'

export default defineConfig(
	createPluginPackConfig({
		neverBundle: ['@pluxum/domain', '@pluxum/core', 'hono', 'jose'],
	}),
)
