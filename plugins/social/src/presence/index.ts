import { type ForumApiService, ACTIVITY_WAIT_MAX_MS, type ForumResult } from '@pluxum/core'
import type { ForumApi } from '@pluxum/core/types'
import { type Principal } from '@pluxum/domain'
import { definePlugin } from '@pluxum/sdk'
import { Result } from 'better-result'
import { z } from 'zod'

export const PRESENCE_EXT_ID = 'forum-presence'

/** Viewer heartbeat expires after 45 seconds without a ping. */
export const VIEWER_TTL_MS = 45_000
/** Typing indicator expires after 8 seconds without a typing ping. */
export const TYPING_TTL_MS = 8_000
/** Maximum distinct guest clients tracked per thread. */
export const MAX_GUESTS_PER_THREAD = 200

const TyperDto = z.object({
	userId: z.string(),
	handle: z.string(),
	displayName: z.string(),
})

export const PresenceState = z.object({
	viewers: z.number().int().min(0),
	typers: z.array(TyperDto),
	version: z.number().int().min(0),
})
export type PresenceState = z.infer<typeof PresenceState>

const PingInput = z.object({
	threadId: z.string().max(64),
	clientId: z.string().min(1).max(64),
	typing: z.boolean().optional(),
	leaving: z.boolean().optional(),
})

const StateInput = z.object({
	threadId: z.string().max(64),
	wait: z.string().max(4).optional(),
	version: z.string().max(12).optional(),
})

const ANONYMOUS_TYPER = '匿名成员'

type ViewerEntry = { userId: string | null; expiresAt: number }
type TyperEntry = { userId: string; handle: string; displayName: string; expiresAt: number }
type ThreadPresence = {
	viewers: Map<string, ViewerEntry>
	typers: Map<string, TyperEntry>
	version: number
}

// Keep `@pluxum/core/types` and `@pluxum/core` imported as types so Services augmentation stays visible.
type _RequiredServices = readonly [ForumApi, ForumApiService]

/**
 * Live presence and typing indicators on threads ("N 人正在看", "某某正在回复…").
 * Held strictly in memory with TTL expiry and long-poll wakeup via `forum.publishBus`.
 */
export class ForumPresencePlugin extends definePlugin({
	id: 'presence',
	inject: ['forum', 'api'],
}) {
	private readonly threads = new Map<string, ThreadPresence>()

	override setup(): void {
		this.forum.registerUiSlots({
			id: PRESENCE_EXT_ID,
			slots: ['thread.header', 'thread.view'],
		})
		this.api.registerExtAction({
			extId: PRESENCE_EXT_ID,
			action: 'ping',
			method: 'POST',
			login: false,
			rate: { limit: 60, windowSeconds: 60, bucket: 'actions' },
			input: PingInput,
			output: PresenceState,
			handle: ({ principal, input }) =>
				this.ping(principal, input.threadId, input.clientId, {
					typing: input.typing,
					leaving: input.leaving,
				}),
		})
		this.api.registerExtAction({
			extId: PRESENCE_EXT_ID,
			action: 'state',
			method: 'GET',
			login: false,
			input: StateInput,
			output: PresenceState,
			handle: ({ principal, input, signal }) =>
				this.getState(principal, input.threadId, {
					wait: input.wait,
					version: input.version,
					signal,
				}),
		})
		this.ctx.jobs.memoryEvery('15s', 'prune-presence', () => {
			this.pruneAll(Date.now())
		})
		this.ctx.onDispose(() => {
			this.threads.clear()
		})
	}

	private getOrCreate(threadId: string): ThreadPresence {
		let entry = this.threads.get(threadId)
		if (!entry) {
			entry = { viewers: new Map(), typers: new Map(), version: 0 }
			this.threads.set(threadId, entry)
		}
		return entry
	}

	private pruneThread(threadId: string, now: number): boolean {
		const state = this.threads.get(threadId)
		if (!state) return false
		let changed = false
		for (const [key, entry] of state.viewers) {
			if (entry.expiresAt <= now) {
				state.viewers.delete(key)
				changed = true
			}
		}
		for (const [key, entry] of state.typers) {
			if (entry.expiresAt <= now) {
				state.typers.delete(key)
				changed = true
			}
		}
		if (changed) state.version += 1
		if (state.viewers.size === 0 && state.typers.size === 0) {
			this.threads.delete(threadId)
		}
		return changed
	}

	private pruneAll(now: number): void {
		const threadIds = Array.from(this.threads.keys())
		for (const threadId of threadIds) {
			if (this.pruneThread(threadId, now)) {
				this.forum.publishBus([`presence:${threadId}`])
			}
		}
	}

	private countViewers(state: ThreadPresence): number {
		// Signed-in users with multiple tabs count once per userId; guests count per clientId.
		const users = new Set<string>()
		let guests = 0
		for (const entry of state.viewers.values()) {
			if (entry.userId !== null) users.add(entry.userId)
			else guests += 1
		}
		return users.size + guests
	}

	/** In an anonymous thread only the typer themselves sees who they are. */
	private snapshot(
		threadId: string,
		now: number,
		viewerId: string | null,
		anonymous: boolean,
	): PresenceState {
		if (this.pruneThread(threadId, now)) {
			this.forum.publishBus([`presence:${threadId}`])
		}
		const state = this.threads.get(threadId)
		if (!state) return { viewers: 0, typers: [], version: 0 }
		return {
			viewers: this.countViewers(state),
			typers: [...state.typers.values()].map(({ userId, handle, displayName }, index) =>
				anonymous && userId !== viewerId
					? { userId: `anonymous-${index}`, handle: '', displayName: ANONYMOUS_TYPER }
					: { userId, handle, displayName },
			),
			version: state.version,
		}
	}

	private async isAnonymous(threadId: string): Promise<boolean> {
		return (await this.forum.anonymousThreadIds([threadId])).size > 0
	}

	private async ping(
		principal: Principal,
		threadRef: string,
		clientId: string,
		options: Readonly<{ typing?: boolean; leaving?: boolean }> = {},
	): Promise<ForumResult<PresenceState>> {
		const located = await this.forum.locateThread(principal, threadRef)
		if (located.isErr()) return Result.err(located.error)
		const threadId = located.value.threadId
		const anonymous = await this.isAnonymous(threadId)
		const now = Date.now()
		const cleanClient = clientId.trim()
		const key =
			principal.userId !== null ? `u:${principal.userId}:${cleanClient}` : `g:${cleanClient}`

		if (options.leaving === true) {
			const state = this.threads.get(threadId)
			if (state) {
				const removedViewer = state.viewers.delete(key)
				const removedTyper =
					principal.userId !== null ? state.typers.delete(principal.userId) : false
				if (removedViewer || removedTyper) {
					state.version += 1
					this.forum.publishBus([`presence:${threadId}`])
				}
			}
			return Result.ok(this.snapshot(threadId, now, principal.userId, anonymous))
		}

		const state = this.getOrCreate(threadId)
		const hadViewer = state.viewers.has(key)
		let changed = false
		if (!hadViewer && principal.userId === null) {
			let guests = 0
			for (const entry of state.viewers.values()) {
				if (entry.userId === null) guests += 1
			}
			if (guests < MAX_GUESTS_PER_THREAD) {
				state.viewers.set(key, { userId: null, expiresAt: now + VIEWER_TTL_MS })
				changed = true
			}
		} else {
			state.viewers.set(key, { userId: principal.userId, expiresAt: now + VIEWER_TTL_MS })
			changed = !hadViewer
		}

		if (principal.userId !== null) {
			if (options.typing === true) {
				const existing = state.typers.get(principal.userId)
				if (existing) {
					existing.expiresAt = now + TYPING_TTL_MS
				} else {
					const user = await this.forum.getUser(principal.userId)
					if (user.isOk()) {
						state.typers.set(principal.userId, {
							userId: user.value.id,
							handle: user.value.handle,
							displayName: user.value.displayName,
							expiresAt: now + TYPING_TTL_MS,
						})
						changed = true
					}
				}
			} else if (options.typing === false && state.typers.delete(principal.userId)) {
				changed = true
			}
		}

		if (changed) {
			state.version += 1
			this.forum.publishBus([`presence:${threadId}`])
		}
		return Result.ok(this.snapshot(threadId, now, principal.userId, anonymous))
	}

	private async getState(
		principal: Principal,
		threadRef: string,
		options: Readonly<{ wait?: string; version?: string; signal?: AbortSignal }> = {},
	): Promise<ForumResult<PresenceState>> {
		const located = await this.forum.locateThread(principal, threadRef)
		if (located.isErr()) return Result.err(located.error)
		const threadId = located.value.threadId
		const anonymous = await this.isAnonymous(threadId)
		const waitSec =
			options.wait !== undefined && /^\d+$/.test(options.wait) ? Number(options.wait) : 0
		const knownVersion =
			options.version !== undefined && /^\d+$/.test(options.version)
				? Number(options.version)
				: null

		const current = this.snapshot(threadId, Date.now(), principal.userId, anonymous)
		if (waitSec > 0 && knownVersion !== null && current.version === knownVersion) {
			await this.forum.waitBus(
				[`presence:${threadId}`],
				Math.min(waitSec * 1000, ACTIVITY_WAIT_MAX_MS),
				options.signal,
			)
		}
		return Result.ok(this.snapshot(threadId, Date.now(), principal.userId, anonymous))
	}
}
