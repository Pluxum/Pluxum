import { BACKEND_SHARED_MODULES } from '@pluxum/sdk'
import { pluxumPackPlugin } from '@pluxum/sdk/build'
import { defineConfig } from 'vite-plus'

export default defineConfig({
	pack: {
		entry: { server: 'src/server.ts' },
		deps: {
			neverBundle: [...BACKEND_SHARED_MODULES],
			alwaysBundle: ['zod'],
		},
		plugins: [
			pluxumPackPlugin({
				entryFile: 'src/server.ts',
				packageJsonPath: 'package.json',
				writePackageJson: true,
			}),
		],
		format: ['esm'],
		dts: false,
		clean: false,
	},
})
