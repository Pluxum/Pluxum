// The plugin market of the official site. Other forums do not run this plugin: their admins browse
// the market in /admin and install from there (apps/web/app/routes/admin-market.tsx).
import { resolve } from 'node:path'
import type { ForumAuth } from '@pluxum/core'
import {
	createNpmRegistryClient,
	createSigstoreVerify,
	DEFAULT_NPM_REGISTRY,
} from '@pluxum/runtime'
import { definePlugin } from '@pluxum/sdk'
import { z } from 'zod'

import { registerMarketActions } from './actions.ts'
import { MarketCatalog } from './catalog.ts'
import type { MarketContext, MarketRemotes } from './context.ts'
import { tables } from './database.ts'
import { githubKeys } from './github.ts'
import { AuthorListing } from './listing.ts'
import { migrationsDir } from './migrations.ts'
import { PluginReviews } from './review.ts'
import { SafetyListSigner } from './safety-list.ts'
import { EXT_ID, REVIEW_NODE } from './shared.ts'
import { VersionWatcher } from './watch.ts'

export type { MarketRemotes } from './context.ts'
export { SAFETY_LIST_FILE } from './safety-list.ts'
export { EXT_ID as MARKET_EXT_ID, REVIEW_NODE as MARKET_REVIEW_NODE } from './shared.ts'

export const MARKET_MIGRATIONS_DIR = migrationsDir('market')

const Config = z.object({
	signingKey: z
		.string()
		.optional()
		.meta({
			title: '安全清单签名密钥',
			description:
				'一般不用填，首次使用时自动生成。更换为备用密钥时，填 scripts/safety-list-key.mjs 输出的那一行。',
			'x-ui': { widget: 'password' },
		}),
})

/**
 * A catalogue of npm packages their authors listed, and a signed list of recalled versions. It
 * stores no packages; forums install from npm themselves.
 */
export class ForumMarketPlugin extends definePlugin({
	id: 'market',
	inject: ['forum', 'api', 'auth'],
	config: Config,
	database: tables,
}) {
	private watcher!: VersionWatcher

	protected createRemotes(): MarketRemotes {
		return {
			fetch: this.ctx.http.fetch.bind(this.ctx.http),
			registryUrl: DEFAULT_NPM_REGISTRY,
			registry: createNpmRegistryClient(),
			verify: createSigstoreVerify({
				tufCachePath: resolve(process.env.PLUXUM_DATA_DIR?.trim() || '.pluxum-data', 'market/tuf'),
			}),
			githubKeys: githubKeys(),
		}
	}

	protected now(): number {
		return Date.now()
	}

	override async setup(): Promise<void> {
		const auth: ForumAuth = this.auth
		const { db, log, rates, secrets } = this.ctx
		const ctx: MarketContext = {
			db,
			log,
			rates,
			secrets,
			remotes: this.createRemotes(),
			now: () => this.now(),
			origin: () => auth.publicOrigin(),
			changed: async () => {
				catalog.forget()
				await signer.refresh()
			},
		}
		const catalog = new MarketCatalog(ctx)
		const signer = new SafetyListSigner(ctx)
		this.watcher = new VersionWatcher(ctx)
		registerMarketActions(this.api, {
			ctx,
			catalog,
			signer,
			listing: new AuthorListing(ctx, this.watcher),
			reviews: new PluginReviews(ctx, catalog, signer),
			mayReview: (principal) => this.forum.can(principal, REVIEW_NODE),
		})
		this.registerForumEntries()
		await this.ctx.jobs.every('15m', 'poll', () => this.poll())
		await signer.refresh()
	}

	/** Looks for new versions, and for news about the listed ones. */
	poll(): Promise<void> {
		return this.watcher.poll()
	}

	private registerForumEntries(): void {
		this.forum.registerUiSlots({ id: EXT_ID, slots: [] })
		this.forum.registerPermissions({
			id: EXT_ID,
			label: '插件市场',
			nodes: [
				{
					node: REVIEW_NODE,
					label: '审核插件',
					description:
						'审核插件版本、处理举报，以及召回插件。召回会影响所有使用安全清单的站点。还需要能进入管理后台',
					default: 'admin',
				},
			],
		})
		this.forum.registerPaletteCommands({
			id: EXT_ID,
			commands: [
				{ id: 'market', label: '插件市场', keywords: ['market', 'plugins'], href: '/market' },
				{
					id: 'review',
					label: '插件审核',
					keywords: ['market', 'review'],
					href: '/admin/market/review',
					permission: REVIEW_NODE,
				},
			],
		})
		this.forum.registerFooterLinks({
			id: EXT_ID,
			group: '插件',
			links: [{ label: '插件市场', href: '/market' }],
		})
	}
}
