import { createPluginPackConfig } from '@pluxum/sdk/build'
import { defineConfig } from 'tsdown'

export default defineConfig(
	createPluginPackConfig({
		entry: { worker: 'src/worker.ts' },
		neverBundle: ['@pluxum/api', '@pluxum/core', '@pluxum/domain', '@takumi-rs/core'],
	}),
)
