import { createPluginPackConfig } from '@pluxum/sdk/build'
import { defineConfig } from 'vite-plus/pack'

export default defineConfig(
	createPluginPackConfig({
		entry: { worker: 'src/worker.ts' },
		neverBundle: ['@pluxum/api', '@pluxum/core', '@pluxum/domain', '@takumi-rs/core'],
	}),
)
