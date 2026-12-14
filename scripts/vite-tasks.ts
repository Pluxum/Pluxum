import { defineConfig, type UserConfig } from 'vite-plus'

type Task = Exclude<NonNullable<NonNullable<UserConfig['run']>['tasks']>[string], string | string[]>

export const checkCache = {
	input: [
		{ auto: true },
		{ pattern: 'tsconfig.base.json', base: 'workspace' },
		{ pattern: 'mise.toml', base: 'workspace' },
	],
	env: ['CI', 'NODE_ENV'],
	output: [],
} satisfies Exclude<Task['cache'], boolean | undefined>

/** Build dependencies before their consumers. */
export function buildTask(command: string): Task {
	return {
		command,
		dependsOn: [{ task: 'compile', from: ['dependencies', 'devDependencies', 'peerDependencies'] }],
		cache: { ...checkCache, output: ['dist/**', 'web/dist/**'] },
	}
}

/** Standard Vite+ config for a Pluxum plugin package. */
export function pluginViteConfig(
	pack: UserConfig['pack'],
	options: Readonly<{ extraTestEnv?: readonly string[] }> = {},
): UserConfig {
	const testCache = options.extraTestEnv
		? { ...checkCache, env: [...checkCache.env, ...options.extraTestEnv] }
		: checkCache
	return defineConfig({
		pack,
		run: {
			tasks: {
				compile: buildTask('vp pack'),
				'check-tests': { command: 'vp test run', dependsOn: ['compile'], cache: testCache },
				'check-types': { command: 'tsc --noEmit --pretty false', cache: checkCache },
			},
		},
	})
}
