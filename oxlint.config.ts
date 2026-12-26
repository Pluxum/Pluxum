import type { OxlintConfig } from 'oxlint'
import { createPluxumOxlintPluginEntry, pluxumOxlintRuleConfig } from './packages/sdk/src/oxlint.ts'

type RuleMap = NonNullable<OxlintConfig['rules']>

export default {
	env: { builtin: true },
	plugins: ['typescript', 'unicorn', 'import', 'promise', 'react', 'vitest'],
	jsPlugins: [createPluxumOxlintPluginEntry('./packages/sdk/src/oxlint.ts')],
	categories: {
		correctness: 'error',
		suspicious: 'error',
		perf: 'error',
	},
	ignorePatterns: [
		'**/dist/**',
		'**/node_modules/**',
		'**/.vite/**',
		'**/.pluxum-data/**',
		'**/.react-router/**',
		'apps/web/build/**',
		'apps/web/.build-check/**',
	],
	rules: {
		...(pluxumOxlintRuleConfig as RuleMap),
		// Sequential awaits are deliberate here: a transaction owns one client (see
		// no-concurrent-tx-queries.test.ts).
		'eslint/no-await-in-loop': 'off',
		'eslint/no-unused-vars': 'warn',
		'import/no-unassigned-import': 'off',
		'react/exhaustive-deps': 'error',
		'react/react-in-jsx-scope': 'off',
		'react/rules-of-hooks': 'error',
		'typescript/no-unsafe-type-assertion': 'off',
	},
} satisfies OxlintConfig
