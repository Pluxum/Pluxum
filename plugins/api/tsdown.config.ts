import { BACKEND_SHARED_MODULES } from '@pluxum/sdk'
import { pluxumPackPlugin } from '@pluxum/sdk/build'
import { defineConfig } from 'vite-plus/pack'

export default defineConfig({
	tsconfig: './tsconfig.json',
	entry: { index: 'src/index.ts' },
	deps: {
		neverBundle: [
			...BACKEND_SHARED_MODULES,
			'@pluxum/domain',
			'@pluxum/core',
			'@pluxum/auth',
			'@pluxum/runtime',
			'@hono/standard-validator',
			'@standard-schema/spec',
			'hono',
			'zod',
		],
	},
	plugins: [
		pluxumPackPlugin({
			entryFile: 'src/index.ts',
			packageJsonPath: 'package.json',
			writePackageJson: false,
		}),
	],
	// Types come from `src` (package.json `types`); tsdown's dts step needs TypeScript < 7.
	dts: false,
	format: ['esm'],
	sourcemap: true,
	clean: true,
})
