import { definePlugin } from '@pluxum/sdk'
import { LRUCache } from 'lru-cache'
import { z } from 'zod'
import type { ForumCacheContribution } from '../cache.ts'
import type { RenderedBody } from '../content.ts'

export const CACHE_CONTRIBUTION_ID = 'forum-cache.cache'

/** Memory the rendered posts may take together, whatever their number. */
const RENDERED_BYTES_MAX = 64 * 1024 * 1024

export const ForumCacheConfig = z.object({
	listingTtlSeconds: z.number().int().min(1).max(3600).default(60).meta({
		title: '列表缓存时间（秒）',
		description: '写入时自动失效',
	}),
	renderedEntries: z
		.number()
		.int()
		.min(100)
		.max(100_000)
		.default(2000)
		.meta({
			title: '渲染结果条数',
			description: '进程内存缓存上限',
			'x-ui': { step: 100 },
		}),
})
export type ForumCacheConfig = z.infer<typeof ForumCacheConfig>

/**
 * Lends Pluxum Core a cache: rendered post bodies in this process's memory (`lru-cache`), and the
 * overview feed, category pages and community panel in `ctx.cache`. Pluxum Core drops the listings
 * after every write; stopping this plugin makes the core read everything fresh again.
 */
export class ForumCachePlugin extends definePlugin({
	id: 'cache',
	inject: ['forum'],
	config: ForumCacheConfig,
}) {
	private current: ForumCacheConfig = { listingTtlSeconds: 60, renderedEntries: 2000 }
	private rendered: LRUCache<string, RenderedBody> | undefined

	override async setup(): Promise<void> {
		this.open(this.ctx.config)
		this.ctx.onConfigChange((next, prev) => {
			const ttlChanged = next.listingTtlSeconds !== prev.listingTtlSeconds
			this.open(next)
			if (ttlChanged) {
				void this.ctx.cache.clear().catch((error: unknown) => {
					this.ctx.log.warn('could not drop the previous listing cache', { error })
				})
			}
		})
		// Writes made while this plugin was stopped did not clear what the backend still holds.
		await this.ctx.cache.clear()
		const contribution: ForumCacheContribution = {
			id: CACHE_CONTRIBUTION_ID,
			rendered: {
				get: (key) => this.rendered?.get(key),
				set: (key, value) => {
					this.rendered?.set(key, value)
				},
				clear: () => {
					this.rendered?.clear()
				},
			},
			listings: {
				get: (key) => this.ctx.cache.get(key),
				set: (key, value) => this.ctx.cache.set(key, value, this.current.listingTtlSeconds * 1000),
				clear: () => this.ctx.cache.clear(),
			},
		}
		this.ctx.onDispose(this.forum.registerCache(contribution))
	}

	private open(next: ForumCacheConfig): void {
		this.current = next
		this.rendered?.clear()
		this.rendered = new LRUCache<string, RenderedBody>({
			max: next.renderedEntries,
			maxSize: RENDERED_BYTES_MAX,
			// UTF-16 code units, two bytes each; the constant covers the entry itself.
			sizeCalculation: (body) => body.html.length * 2 + 64,
		})
	}
}
