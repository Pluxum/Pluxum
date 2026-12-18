import babel from '@rolldown/plugin-babel'
import { defineConfig } from 'vite-plus/pack'
import getExePath from './node_modules/typescript/lib/getExePath.js'

export default defineConfig({
	entry: { index: 'src/index.ts' },
	plugins: [babel({ plugins: ['@lingui/babel-plugin-lingui-macro'] })],
	dts: { generator: 'tsgo', tsgo: { path: getExePath() } },
	deps: {
		neverBundle: [
			'react',
			'react/jsx-runtime',
			'react-dom',
			'@heroui/react',
			'@lingui/core',
			'@lingui/react',
			'@pluxum/domain',
			'@tanstack/react-hotkeys',
			'lucide-react',
			'react-router',
			'react-aria-components',
		],
	},
	format: ['esm'],
	sourcemap: true,
	clean: true,
})
