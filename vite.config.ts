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
					'@pluxum/core#check-tests',
					'@pluxum/auth#check-tests',
					'@pluxum/api#check-tests',
					'@pluxum/redis#check-tests',
					'@pluxum/posts#check-tests',
					'@pluxum/reactions#check-tests',
					'@pluxum/drafts#check-tests',
					'@pluxum/follows#check-tests',
					'@pluxum/messages#check-tests',
					'@pluxum/push#check-tests',
					'@pluxum/solved#check-tests',
					'@pluxum/quotes#check-tests',
					'@pluxum/tags#check-tests',
					'@pluxum/collections#check-tests',
					'@pluxum/polls#check-tests',
					'@pluxum/revive#check-tests',
					'@pluxum/weather#check-tests',
					'@pluxum/presence#check-tests',
					'@pluxum/annotations#check-tests',
					'@pluxum/forks#check-tests',
					'@pluxum/wiki#check-tests',
					'@pluxum/trust#check-tests',
					'@pluxum/digest#check-tests',
					'@pluxum/live#check-tests',
					'@pluxum/schedule#check-tests',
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
