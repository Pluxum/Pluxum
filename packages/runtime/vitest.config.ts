import { defineConfig } from 'vitest/config'

export default defineConfig({
	test: {
		include: ['tests/**/*.test.ts'],
		// Avoid concurrent PGlite WASM cold starts competing with workspace builds.
		fileParallelism: false,
		passWithNoTests: false,
	},
})
