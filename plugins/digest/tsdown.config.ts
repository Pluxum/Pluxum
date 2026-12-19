import { createPluginPackConfig } from '@pluxum/sdk/build'
import { defineConfig } from 'tsdown'

export default defineConfig(
	createPluginPackConfig({
		neverBundle: ['@pluxum/api', '@pluxum/auth', '@pluxum/core', '@pluxum/domain', '@pluxum/posts'],
	}),
)
