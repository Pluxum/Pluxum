import { defineConfig } from 'vite-plus/pack'
import getExePath from './node_modules/typescript/lib/getExePath.js'

export default defineConfig({
	entry: {
		index: 'src/index.ts',
		'http/index': 'src/http/index.ts',
		'vite/index': 'src/vite/index.ts',
		'web/index': 'src/web/index.ts',
		'web/pages': 'src/web/pages.ts',
		'testing/index': 'src/testing/index.ts',
	},
	dts: { generator: 'tsgo', tsgo: { path: getExePath() } },
	deps: {
		neverBundle: [
			'@hono/node-server',
			'@pluxum/sdk',
			'@pluxum/sdk/web',
			'@standard-schema/spec',
			'better-result',
			'croner',
			'drizzle-orm',
			'drizzle-orm/pg-core',
			'hono',
			'jose',
			'keyv',
			'lru-cache',
			'pino',
			'pg',
			'pg-boss',
			'react-router',
			'redis',
			's3mini',
			'tinypool',
			'vite',
			'zod',
			'@electric-sql/pglite',
		],
	},
	format: ['esm'],
	sourcemap: true,
	clean: true,
})
