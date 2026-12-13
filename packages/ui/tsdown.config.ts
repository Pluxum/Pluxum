import { defineConfig } from 'vite-plus/pack'

export default defineConfig({
	entry: { index: 'src/index.ts' },
	dts: { generator: 'oxc' },
	deps: {
		neverBundle: [
			'react',
			'react/jsx-runtime',
			'react-dom',
			'@heroui/react',
			'react-aria-components',
		],
	},
	format: ['esm'],
	sourcemap: true,
	clean: true,
})
