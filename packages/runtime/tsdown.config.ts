import { defineConfig } from 'vite-plus/pack'
import getExePath from './node_modules/typescript/lib/getExePath.js'

export default defineConfig({
	entry: {
		index: 'src/index.ts',
		'http/index': 'src/http/index.ts',
		'vite/index': 'src/vite/index.ts',
		'web/index': 'src/web/index.ts',
	},
	dts: { generator: 'tsgo', tsgo: { path: getExePath() } },
	deps: {
		neverBundle: [
			'@hono/node-server',
			'@hono/node-server/serve-static',
			'@hono/standard-validator',
			'@pluxum/sdk',
			'@pluxum/sdk/web',
			'@standard-schema/spec',
			'better-result',
			'drizzle-orm',
			'drizzle-orm/pg-core',
			'hono',
			'hono/factory',
			'jose',
			'pino',
			'pg',
			'react-router',
			'react-router-hono-server',
			'vite',
			'@electric-sql/pglite',
		],
	},
	format: ['esm'],
	sourcemap: true,
	clean: true,
})
