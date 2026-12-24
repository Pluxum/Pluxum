import { defineConfig } from 'tsdown'

export default defineConfig({
	entry: { index: 'src/index.ts' },
	dts: { generator: 'tsgo' },
	format: ['esm'],
	sourcemap: true,
	clean: true,
})
