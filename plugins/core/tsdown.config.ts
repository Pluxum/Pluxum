import { BACKEND_SHARED_MODULES } from '@pluxum/sdk'
import { pluxumPackPlugin } from '@pluxum/sdk/build'
import { defineConfig } from 'vite-plus/pack'

export default defineConfig({
	tsconfig: './tsconfig.json',
	entry: { index: 'src/index.ts', types: 'src/types.ts' },
	deps: {
		neverBundle: [
			...BACKEND_SHARED_MODULES,
			'@pluxum/domain',
			'lru-cache',
			'marked',
			'sanitize-html',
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
	dts: { eager: true, sourcemap: true },
	format: ['esm'],
	sourcemap: true,
	clean: true,
})
