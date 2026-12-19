import { createPluginPackConfig, pluxumPackPlugin } from '@pluxum/sdk/build'
import { defineConfig } from 'tsdown'

const pack = createPluginPackConfig({
	neverBundle: ['@pluxum/core', '@pluxum/domain'],
})

export default defineConfig({
	...pack,
	plugins: [
		pluxumPackPlugin({
			entryFile: 'src/activitypub/index.ts',
			packageJsonPath: 'package.json',
			writePackageJson: false,
		}),
	],
})
