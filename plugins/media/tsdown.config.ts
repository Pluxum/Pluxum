import { createPluginPackConfig, pluxumPackPlugin } from '@pluxum/sdk/build'
import { defineConfig } from 'tsdown'

const pack = createPluginPackConfig({
	entry: { worker: 'src/og/worker.ts' },
	neverBundle: ['@pluxum/core', '@pluxum/domain', '@takumi-rs/core'],
})

export default defineConfig({
	...pack,
	plugins: [
		pluxumPackPlugin({
			entryFile: 'src/attachments/index.ts',
			packageJsonPath: 'package.json',
			writePackageJson: false,
		}),
	],
})
