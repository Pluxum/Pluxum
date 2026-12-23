import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { ExtFileObject, ForumApiService, ForumResult } from '@pluxum/core'
import type { ForumApi } from '@pluxum/core/types'
import { failure, GUEST } from '@pluxum/domain'
import { definePlugin } from '@pluxum/sdk'
import { Result } from 'better-result'
import { z } from 'zod'
import {
	CARD_HEIGHT,
	CARD_WIDTH,
	clip,
	NOTE_CHARS,
	plainText,
	threadCardNode,
	type ThreadCard,
} from './card.ts'
import type { OgRenderRequest } from './worker.ts'

export * from './card.ts'

const WORKER_EXT = import.meta.filename.endsWith('.ts') ? '.ts' : '.mjs'
/** Path to the Takumi Tinypool worker entrypoint for `RuntimeWorkersManager`. */
export const OG_WORKER_FILE = resolve(import.meta.dirname, `worker${WORKER_EXT}`)

/** The extension's ID: its segment of `/api/forum/ext/:extId/files/:fileId`. */
export const OG_EXT_ID = 'forum-og'

/** Where a thread's card is served, relative to the forum origin. */
export function threadCardPath(threadRef: string): string {
	return `/api/forum/ext/${OG_EXT_ID}/files/${encodeURIComponent(threadRef)}.png`
}

export const ForumOgConfig = z.object({
	fontFiles: z
		.array(z.string().trim().min(1))
		.default([])
		.meta({
			title: '字体文件',
			description: '服务器路径，叠加 FONT_FILES 环境变量',
			'x-ui': { itemLabel: '字体路径', addLabel: '添加字体' },
		}),
})
export type ForumOgConfig = z.infer<typeof ForumOgConfig>

const threadNotFound = () =>
	Result.err(failure('not_found', 'entity.not_found', { entity: 'thread' }))

/** Rendered cards kept in memory; a card is re-rendered when what it shows changes. */
const CACHE_ENTRIES = 256

type CachedCard = Readonly<{ etag: string; png: Uint8Array<ArrayBuffer> }>
type FontSignature = Readonly<{ files: readonly string[]; key: string }>

function parseEnvFontFiles(raw: string | undefined): string[] {
	const trimmed = raw?.trim()
	if (!trimmed) return []
	const parsed: unknown = JSON.parse(trimmed)
	if (
		!Array.isArray(parsed) ||
		parsed.some((entry) => typeof entry !== 'string' || !entry.trim())
	) {
		throw new TypeError('FONT_FILES must be a JSON array of non-empty font file paths')
	}
	return parsed.map((entry: string) => entry.trim())
}

// Keep `@pluxum/core/types` and `@pluxum/core` imported as types so Services augmentation stays visible.
type _RequiredServices = readonly [ForumApi, ForumApiService]

/** What other parts of the host may ask of the running og plugin (`Services['og']`). */
export type OgApi = Readonly<{
	/** Drops the cards kept in memory, so each is drawn anew when next asked for; answers how many. */
	clearCache(): number
}>

declare module '@pluxum/sdk' {
	interface Services {
		og: OgApi
	}
}

/**
 * Social cards (Open Graph images) for threads, drawn with Takumi in the shared Worker pool.
 * `GET /api/forum/ext/forum-og/files/<thread ref>.png` answers a 1200×630 PNG of what a guest
 * sees: the thread's title (a note's opening words), category, author, date and reply count.
 *
 * Fonts come from `config.fontFiles` and the `FONT_FILES` environment variable. Without a CJK font
 * Chinese text cannot be drawn, so configure one (e.g. `FONT_FILES`).
 *
 * It fills the `thread.social` slot, which tells the frontend to point `og:image` here; stopped,
 * thread pages fall back to the site-wide image.
 */
export class ForumOgPlugin extends definePlugin({
	id: 'og',
	inject: ['forum', 'api'],
	provides: 'og',
	config: ForumOgConfig,
}) {
	private readonly cards = new Map<string, CachedCard>()
	private readonly pending = new Map<string, Promise<CachedCard>>()
	private mark?: Readonly<{ url: string; version: string; src: string }>
	private envFontFiles: readonly string[] = []
	private warnedNoFonts = false

	override setup(): OgApi {
		this.envFontFiles = parseEnvFontFiles(process.env.FONT_FILES)
		this.api.registerExtFile({
			extId: OG_EXT_ID,
			read: ({ principal, fileId, ifNoneMatch }) => this.readCard(principal, fileId, ifNoneMatch),
		})
		this.forum.registerUiSlots({ id: OG_EXT_ID, slots: ['thread.social'] })
		this.ctx.onDispose(() => {
			this.cards.clear()
			this.pending.clear()
			this.mark = undefined
		})
		return {
			clearCache: () => {
				const cleared = this.cards.size
				this.cards.clear()
				this.mark = undefined
				return cleared
			},
		}
	}

	/**
	 * The logo uploaded in admin (`brand.logo`) as a data URL, kept until the upload changes;
	 * undefined draws the Pluxum mark.
	 */
	private async loadMark(): Promise<Readonly<{ version: string; src: string }> | undefined> {
		const url = this.forum.site().brand.logo
		if (url === null) return undefined
		if (this.mark?.url === url) return this.mark
		const asset = await this.forum.brandAsset('logo')
		if (!asset) return undefined
		const mark = {
			url,
			version: asset.version,
			src: `data:${asset.type};base64,${Buffer.from(asset.bytes).toString('base64')}`,
		}
		this.mark = mark
		return mark
	}

	private async resolveFonts(): Promise<FontSignature> {
		const configured = [...new Set([...this.ctx.config.fontFiles, ...this.envFontFiles])]
		const checked = await Promise.all(
			configured.map(async (filePath) => {
				try {
					const info = await stat(filePath)
					if (!info.isFile()) {
						this.ctx.log.warn('Configured font path is not a file', { filePath })
						return null
					}
					return { filePath, stamp: [filePath, info.size, info.mtimeMs] as const }
				} catch (error) {
					this.ctx.log.warn('Configured font file is unreadable', { filePath, error })
					return null
				}
			}),
		)
		const valid: string[] = []
		const stamps: Array<readonly [string, number, number]> = []
		for (const item of checked) {
			if (!item) continue
			valid.push(item.filePath)
			stamps.push(item.stamp)
		}
		if (valid.length === 0 && !this.warnedNoFonts) {
			this.warnedNoFonts = true
			this.ctx.log.warn(
				'No font files loaded: social cards cannot draw CJK text. Configure FONT_FILES.',
			)
		}
		const key = createHash('sha256').update(JSON.stringify(stamps)).digest('hex').slice(0, 16)
		return { files: valid, key }
	}

	/** The card of the thread `<ref>.png`, as a guest sees it. */
	private async readCard(
		principal: { userId: string | null },
		fileId: string,
		ifNoneMatch?: string | null,
	): Promise<ForumResult<ExtFileObject | 'not_modified'>> {
		const ref = /^(.+)\.png$/.exec(fileId)?.[1]
		if (!ref) return threadNotFound()
		// Always as a guest: the image is public and cached, so it must never show a restricted thread.
		const detail = await this.forum.getThread(GUEST, ref, { pageSize: 1 })
		if (detail.isErr()) return detail
		const { thread, category, posts } = detail.value
		const opening = posts.items.find((post) => post.number === 1)
		const note = thread.kind === 'note' || thread.title === ''
		const card: ThreadCard = {
			site: this.forum.site().name,
			category: category.name,
			heading: note
				? clip(opening && !opening.deleted ? plainText(opening.bodyHtml) : '', NOTE_CHARS)
				: thread.title,
			note,
			author: thread.author.displayName,
			date: thread.createdAt.slice(0, 10),
			replyCount: thread.replyCount,
		}
		const fonts = await this.resolveFonts()
		const mark = await this.loadMark()
		const etag = `"${createHash('sha256')
			.update(JSON.stringify([card, fonts.key, mark?.version ?? null]))
			.digest('base64url')
			.slice(0, 27)}"`
		if (
			ifNoneMatch
				?.split(',')
				.map((part) => part.trim())
				.includes(etag)
		) {
			return Result.ok('not_modified')
		}
		const cached = this.cards.get(thread.id)
		if (cached?.etag === etag) {
			this.cards.delete(thread.id)
			this.cards.set(thread.id, cached)
			return Result.ok({
				body: cached.png,
				contentType: 'image/png',
				size: cached.png.byteLength,
				etag,
			})
		}
		// Guests share one allowance, link previews and crawlers among them, so it is larger.
		const { userId } = principal
		const decision = await this.ctx.rates.consume(
			`og:render:${userId ?? 'guest'}`,
			userId === null ? 120 : 30,
			60_000,
		)
		if (!decision.allowed) {
			const seconds = Math.max(1, Math.ceil(decision.retryAfterMs / 1000))
			return Result.err(failure('rate_limited', 'rate.limited', { bucket: 'actions', seconds }))
		}
		const rendered = await this.render(thread.id, etag, card, fonts, mark?.src)
		return Result.ok({
			body: rendered.png,
			contentType: 'image/png',
			size: rendered.png.byteLength,
			etag,
		})
	}

	private async render(
		key: string,
		etag: string,
		card: ThreadCard,
		fonts: FontSignature,
		markSrc?: string,
	): Promise<CachedCard> {
		const cached = this.cards.get(key)
		if (cached?.etag === etag) {
			// Most recently used last.
			this.cards.delete(key)
			this.cards.set(key, cached)
			return cached
		}
		const pendingKey = `${key}:${etag}`
		const inFlight = this.pending.get(pendingKey)
		if (inFlight) return inFlight
		const job = (async () => {
			const request: OgRenderRequest = {
				node: threadCardNode(card, 'sans-serif', markSrc),
				width: CARD_WIDTH,
				height: CARD_HEIGHT,
				fontFiles: fonts.files,
				fontKey: fonts.key,
			}
			const bytes = await this.ctx.workers.run<Uint8Array>('renderOgCard', request)
			const png = new Uint8Array(bytes)
			const entry = { etag, png }
			this.cards.delete(key)
			this.cards.set(key, entry)
			while (this.cards.size > CACHE_ENTRIES) {
				const oldest = this.cards.keys().next().value
				if (oldest === undefined) break
				this.cards.delete(oldest)
			}
			return entry
		})()
		this.pending.set(pendingKey, job)
		try {
			return await job
		} finally {
			this.pending.delete(pendingKey)
		}
	}
}

export default ForumOgPlugin
