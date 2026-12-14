import type { OxlintConfig } from 'vite-plus/lint'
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
		'apps/p0-prototype/build/**',
		'apps/p0-prototype/fixtures/**/dist/**',
	],
	rules: {
		...(pluxumOxlintRuleConfig as RuleMap),
		'eslint/no-unused-vars': 'warn',
		'import/no-unassigned-import': 'off',
		'react/exhaustive-deps': 'error',
		'react/react-in-jsx-scope': 'off',
		'react/rules-of-hooks': 'error',
	},
} satisfies OxlintConfig
