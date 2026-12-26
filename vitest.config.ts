import { defineConfig } from 'vitest/config'

export default defineConfig({
	test: {
		maxWorkers: '100%',
		passWithNoTests: false,
		projects: [
			{
				test: {
					name: 'server',
					isolate: false,
					include: [
						'packages/{domain,runtime,sdk}/tests/**/*.test.ts',
						'plugins/*/tests/**/*.test.ts',
					],
					exclude: ['packages/runtime/tests/infra-failures.test.ts'],
					testTimeout: 20_000,
				},
			},
			{
				test: {
					name: 'server-isolated',
					include: ['packages/runtime/tests/infra-failures.test.ts'],
					testTimeout: 20_000,
				},
			},
			{
				test: {
					name: 'sdk-web',
					root: 'packages/sdk',
					environment: 'happy-dom',
					include: ['tests/**/*.test.tsx'],
				},
			},
			'apps/web',
		],
	},
})
