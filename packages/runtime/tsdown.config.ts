import { defineConfig } from 'vite-plus/pack'
import getExePath from './node_modules/typescript/lib/getExePath.js'

export default defineConfig({
	entry: { index: 'src/index.ts' },
	dts: { generator: 'tsgo', tsgo: { path: getExePath() } },
	deps: {
		neverBundle: [
			'@pluxum/sdk',
			'@pluxum/sdk/web',
			'@standard-schema/spec',
			'better-result',
			'drizzle-orm',
			'drizzle-orm/pg-core',
			'jose',
			'pino',
			'pg',
			'@electric-sql/pglite',
		],
	},
	format: ['esm'],
	sourcemap: true,
	clean: true,
})
