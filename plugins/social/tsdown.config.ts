import { createPluginPackConfig, pluxumPackPlugin } from '@pluxum/sdk/build'
import { defineConfig } from 'tsdown'

// `src/index.ts` only re-exports the plugins this package holds, so the pack plugin reads the
// `definePlugin({ id })` metadata of the package's first plugin instead.
export default defineConfig({
	...createPluginPackConfig({
		neverBundle: ['@pluxum/core', '@pluxum/domain'],
	}),
	plugins: [
		pluxumPackPlugin({
			entryFile: 'src/follows/index.ts',
			packageJsonPath: 'package.json',
			writePackageJson: false,
		}),
	],
})
