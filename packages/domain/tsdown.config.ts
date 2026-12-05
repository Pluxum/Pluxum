import { defineConfig } from 'vite-plus/pack'
import getExePath from './node_modules/typescript/lib/getExePath.js'

export default defineConfig({
	entry: { index: 'src/index.ts' },
	dts: { generator: 'tsgo', tsgo: { path: getExePath() } },
	format: ['esm'],
	sourcemap: true,
	clean: true,
})
