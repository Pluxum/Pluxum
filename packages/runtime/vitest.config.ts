import { defineConfig } from 'vitest/config'

export default defineConfig({
	test: {
		include: ['tests/**/*.test.ts'],
		// Avoid concurrent PGlite WASM cold starts competing with workspace builds.
		fileParallelism: false,
		// PGlite cold starts take several seconds on a busy machine; plugins use the same bound.
		testTimeout: 20_000,
		passWithNoTests: false,
	},
})
