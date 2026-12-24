import { createPluginPackConfig } from '@pluxum/sdk/build'
import { defineConfig } from 'tsdown'

export default defineConfig(
	createPluginPackConfig({
		neverBundle: ['@pluxum/core', '@pluxum/domain', '@pluxum/runtime', 'sanitize-html'],
	}),
)
