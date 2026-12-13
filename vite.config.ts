import { defineConfig } from 'vite-plus'
import lint from './oxlint.config'
import fmt from './oxfmt.config'

export default defineConfig({
	fmt,
	lint: { ...lint, options: { typeAware: true, typeCheck: true } },
	run: {
		cache: { scripts: false, tasks: true },
		tasks: {
			'governance:check': {
				command: 'pluxel workspace doctor && node scripts/check-workspace-governance.mjs',
				cache: false,
			},
			'verify:checks': { command: 'vp check', cache: false },
			tegami: { command: 'node scripts/tegami.mjs', cache: false },
			'workspace:build': { command: [], dependsOn: ['@pluxum/host#compile', '@pluxum/web#build'] },
			'workspace:test': {
				command: [],
				dependsOn: [
					'@pluxum/domain#check-tests',
					'@pluxum/sdk#check-tests',
					'@pluxum/runtime#check-tests',
					'@pluxum/ui#check-tests',
					'@pluxum/core#check-tests',
					'@pluxum/auth#check-tests',
					'@pluxum/api#check-tests',
					'@pluxum/redis#check-tests',
					'@pluxum/posts#check-tests',
					'@pluxum/follows#check-tests',
					'@pluxum/attachments#check-tests',
					'@pluxum/mail#check-tests',
					'@pluxum/messages#check-tests',
					'@pluxum/push#check-tests',
					'@pluxum/quotes#check-tests',
					'@pluxum/tags#check-tests',
					'@pluxum/collections#check-tests',
					'@pluxum/modes#check-tests',
					'@pluxum/weather#check-tests',
					'@pluxum/presence#check-tests',
					'@pluxum/annotations#check-tests',
					'@pluxum/forks#check-tests',
					'@pluxum/trust#check-tests',
					'@pluxum/digest#check-tests',
					'@pluxum/bounty#check-tests',
					'@pluxum/activitypub#check-tests',
					'@pluxum/agents#check-tests',
					'@pluxum/notifications#check-tests',
					'@pluxum/search#check-tests',
					'@pluxum/moderation#check-tests',
					'@pluxum/footer#check-tests',
					'@pluxum/og#check-tests',
					'@pluxum/web#typecheck',
					'@pluxum/web#test',
				],
			},
			'workspace:verify': {
				command: [],
				cache: false,
				dependsOn: ['governance:check', 'verify:checks', 'workspace:test', 'workspace:build'],
			},
		},
	},
})
