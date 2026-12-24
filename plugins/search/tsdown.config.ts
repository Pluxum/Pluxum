import { createPluginPackConfig } from '@pluxum/sdk/build'
import { defineConfig } from 'tsdown'

export default defineConfig(
	createPluginPackConfig({
		neverBundle: ['@node-rs/jieba', '@pluxum/core', '@pluxum/domain'],
	}),
)
