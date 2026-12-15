import babel from '@rolldown/plugin-babel'
import { defineConfig } from 'vitest/config'

export default defineConfig({
	plugins: [babel({ plugins: ['@lingui/babel-plugin-lingui-macro'] })],
	test: {
		environment: 'happy-dom',
		include: ['tests/**/*.test.{ts,tsx}'],
		passWithNoTests: false,
	},
})
