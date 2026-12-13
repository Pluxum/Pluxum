import { defineConfig } from 'vite-plus/pack'

export default defineConfig({
	entry: {
		index: 'src/index.ts',
		web: 'src/web.ts',
		build: 'src/build.ts',
		oxlint: 'src/oxlint.ts',
	},
	dts: { generator: 'oxc' },
	deps: {
		neverBundle: [
			'@standard-schema/spec',
			'better-result',
			'drizzle-orm',
			'drizzle-orm/pg-core',
			'oxc-parser',
			'react',
			'react/jsx-runtime',
		],
	},
	format: ['esm'],
	sourcemap: true,
	clean: true,
})
