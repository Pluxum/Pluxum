// The signed list of recalls and reviews that other forums download.
import { createHash } from 'node:crypto'
import { generateSafetyListKey, signSafetyList, type SafetyListKey } from '@pluxum/runtime'
import { and, asc, eq } from 'drizzle-orm'
import { z } from 'zod'

import { activeRecalls } from './catalog.ts'
import { DAY_MS, type MarketContext } from './context.ts'
import type { ReviewDesk } from './contract.ts'
import { safetyList, versions } from './database.ts'
import { EXT_ID } from './shared.ts'

export const SAFETY_LIST_FILE = 'safety-list.jws'
/** Secret record with the key that signs the list, as the JSON of a `SafetyListKey`. */
const SIGNING_KEY = 'signingKey'
const LIST_LIFETIME_MS = 30 * DAY_MS

const StoredKey = z.object({
	kid: z.string().regex(/^[\w.-]+$/),
	x: z.string().min(1),
	d: z.string().min(1),
})

export class SafetyListSigner {
	private readonly ctx: MarketContext
	private signing: Promise<unknown> = Promise.resolve()

	constructor(ctx: MarketContext) {
		this.ctx = ctx
	}

	/** The list as served; `undefined` before the first one is signed. */
	async current(): Promise<typeof safetyList.$inferSelect | undefined> {
		const [row] = await this.ctx.db.select().from(safetyList)
		return row
	}

	/** What a reviewer sees of it; `null` while there is no list or no key. */
	async describe(): Promise<ReviewDesk['safetyList']> {
		const [list, key] = await Promise.all([this.current(), this.key().catch(() => null)])
		if (!list || !key) return null
		return {
			sequence: list.sequence,
			issuedAt: list.issuedAt.toISOString(),
			key: `${key.kid}:${key.x}`,
			url: `${this.ctx.origin() ?? '<origin>'}/api/forum/ext/${EXT_ID}/files/${SAFETY_LIST_FILE}`,
		}
	}

	/** The key that signs the list, made on first use. Rejects while secrets cannot be read. */
	private async key(): Promise<SafetyListKey> {
		const stored = await this.ctx.secrets.get(SIGNING_KEY)
		if (stored !== null) return StoredKey.parse(JSON.parse(stored))
		const day = new Date(this.ctx.now()).toISOString().slice(0, 10)
		const made = await generateSafetyListKey(`market-${day}`)
		await this.ctx.secrets.set(SIGNING_KEY, JSON.stringify(made))
		this.ctx.log.info('Made a key to sign the safety list with', { key: `${made.kid}:${made.x}` })
		return made
	}

	/**
	 * Signs the list again when it changed or is a day old. A failure is logged and leaves the last
	 * list in place; the next poll tries again.
	 */
	refresh(): Promise<void> {
		const run = this.signing.then(async () => {
			try {
				await this.signIfNeeded()
			} catch (error) {
				this.ctx.log.error('Could not sign the safety list', { error })
			}
			return undefined
		})
		this.signing = run
		return run
	}

	private async signIfNeeded(): Promise<void> {
		const key = await this.key()
		const [recalls, reviewed, [last]] = await Promise.all([
			activeRecalls(this.ctx),
			this.ctx.db
				.select({
					package: versions.package,
					version: versions.version,
					integrity: versions.integrity,
				})
				.from(versions)
				.where(and(eq(versions.status, 'listed'), eq(versions.reviewed, true)))
				.orderBy(asc(versions.package), asc(versions.version)),
			this.ctx.db.select().from(safetyList),
		])
		const contentHash = createHash('sha256')
			.update(JSON.stringify([key.kid, key.x, recalls, reviewed]))
			.digest('hex')
		const now = this.ctx.now()
		if (last?.contentHash === contentHash && now - last.issuedAt.getTime() < DAY_MS) return
		// Counted from the clock, so a database restored from a backup does not fall behind the
		// lists forums already have.
		const sequence = Math.max((last?.sequence ?? 0) + 1, Math.floor(now / 1000))
		const issuedAt = new Date(now)
		const jws = await signSafetyList(
			{
				sequence,
				issuedAt: issuedAt.toISOString(),
				expiresAt: new Date(now + LIST_LIFETIME_MS).toISOString(),
				advisories: recalls,
				reviewed,
			},
			key,
		)
		const values = { sequence, contentHash, jws, issuedAt }
		await this.ctx.db
			.insert(safetyList)
			.values({ id: 1, ...values })
			.onConflictDoUpdate({ target: safetyList.id, set: values })
	}
}
