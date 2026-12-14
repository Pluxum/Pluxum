import { defineConfig } from 'vitest/config'

export default defineConfig({
	test: {
		passWithNoTests: false,
		testTimeout: 20_000,
		include: ['tests/**/*.test.ts'],
	},
})
