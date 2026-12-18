import { defineConfig } from 'vitest/config'

export default defineConfig({
	test: {
		include: ['tests/**/*.test.{ts,tsx}'],
		// sdk-types and pack-and-oxlint run tsc / vp pack; a busy machine needs the same bound as runtime.
		testTimeout: 20_000,
		passWithNoTests: false,
	},
})
