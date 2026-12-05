import { isEntityId, type Principal } from '@pluxum/domain'
import { ForumApiPlugin } from '@pluxum/api'
import { ACTIVITY_WAIT_MAX_MS, ForumCorePlugin, type ForumResult } from '@pluxum/core'
import { BasePlugin, defineServiceRef, Plugin } from '@pluxel/core'
import { Result } from '@pluxel/core/better-result'
import type { Workbench } from '@pluxel/workbench'
import { Type, type Static } from 'typebox'
import { PresenceWorkbench, type PresenceStatus } from './workbench'

const WorkbenchRef = defineServiceRef<Workbench>()

export const PRESENCE_EXT_ID = 'forum-presence'

/** Viewer heartbeat expires after 45 seconds without a ping. */
export const VIEWER_TTL_MS = 45_000
/** Typing indicator expires after 8 seconds without a typing ping. */
export const TYPING_TTL_MS = 8_000
const PRUNE_INTERVAL_MS = 15_000

const TyperDto = Type.Object({
	userId: Type.String(),
	handle: Type.String(),
	displayName: Type.String(),
})

export const PresenceState = Type.Object({
	viewers: Type.Integer({ minimum: 0 }),
	typers: Type.Array(TyperDto),
	version: Type.Integer({ minimum: 0 }),
})
export type PresenceState = Static<typeof PresenceState>

const PingInput = Type.Object({
	threadId: Type.String({ maxLength: 64 }),
	clientId: Type.String({ minLength: 1, maxLength: 64 }),
	typing: Type.Optional(Type.Boolean()),
	leaving: Type.Optional(Type.Boolean()),
})

const StateInput = Type.Object({
	threadId: Type.String({ maxLength: 64 }),
	wait: Type.Optional(Type.String({ maxLength: 4 })),
	version: Type.Optional(Type.String({ maxLength: 12 })),
})

const ANONYMOUS_TYPER = '匿名成员'

type ViewerEntry = { userId: string | null; expiresAt: number }
type TyperEntry = { userId: string; handle: string; displayName: string; expiresAt: number }
type ThreadPresence = {
	viewers: Map<string, ViewerEntry>
	typers: Map<string, TyperEntry>
	version: number
}

/**
 * Live presence and typing indicators on threads ("N 人正在看", "某某正在回复…").
 * Held strictly in memory with TTL expiry and long-poll wakeup via `ForumCorePlugin.publishBus`.
 */
@Plugin({ displayName: 'Pluxum Presence' })
export class ForumPresencePlugin extends BasePlugin {
	private readonly threads = new Map<string, ThreadPresence>()

	constructor(
		private readonly core: ForumCorePlugin,
		private readonly api: ForumApiPlugin,
	) {
		super()
	}

	protected override init(): void {
		this.ctx.effects.defer(
			this.core.registerUiSlots({
				id: PRESENCE_EXT_ID,
				slots: ['thread.header', 'thread.view'],
			}),
		)
		this.ctx.effects.defer(
			this.api.registerExtAction({
				extId: PRESENCE_EXT_ID,
				action: 'ping',
				method: 'POST',
				login: false,
				input: PingInput,
				output: PresenceState,
				handle: ({ principal, input }) =>
					this.ping(principal, input.threadId, input.clientId, {
						typing: input.typing,
						leaving: input.leaving,
					}),
			}),
		)
		this.ctx.effects.defer(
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
			}),
		)
		const timer = setInterval(() => this.pruneAll(Date.now()), PRUNE_INTERVAL_MS)
		this.ctx.effects.defer(() => {
			clearInterval(timer)
			this.threads.clear()
		})
		this.ctx.service(WorkbenchRef)?.publish(PresenceWorkbench, {
			presence: () => ({ load: async () => ({ status: this.workbenchStatus() }) }),
		})
	}

	private workbenchStatus(): PresenceStatus {
		const now = Date.now()
		this.pruneAll(now)
		let onlineViewers = 0
		let activeTypers = 0
		for (const state of this.threads.values()) {
			onlineViewers += this.countViewers(state)
			activeTypers += state.typers.size
		}
		return {
			activeThreads: this.threads.size,
			onlineViewers,
			activeTypers,
		}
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
				this.core.publishBus([`presence:${threadId}`])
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
		this.pruneThread(threadId, now)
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
		return (await this.core.anonymousThreadIds([threadId])).size > 0
	}

	async ping(
		principal: Principal,
		threadRef: string,
		clientId: string,
		options: Readonly<{ typing?: boolean; leaving?: boolean }> = {},
	): Promise<ForumResult<PresenceState>> {
		const located = await this.core.locateThread(principal, threadRef)
		if (located.isErr()) return Result.err(located.error)
		const threadId = located.value.threadId
		const anonymous = await this.isAnonymous(threadId)
		const now = Date.now()
		const cleanClient = clientId.trim().slice(0, 64)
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
					this.core.publishBus([`presence:${threadId}`])
				}
			}
			return Result.ok(this.snapshot(threadId, now, principal.userId, anonymous))
		}

		const state = this.getOrCreate(threadId)
		const hadViewer = state.viewers.has(key)
		state.viewers.set(key, { userId: principal.userId, expiresAt: now + VIEWER_TTL_MS })
		let changed = !hadViewer

		if (principal.userId !== null && isEntityId(principal.userId)) {
			if (options.typing === true) {
				const hadTyper = state.typers.has(principal.userId)
				const existing = state.typers.get(principal.userId)
				if (existing) {
					existing.expiresAt = now + TYPING_TTL_MS
				} else {
					const user = await this.core.getUser(principal.userId)
					if (user.isOk()) {
						state.typers.set(principal.userId, {
							userId: user.value.id,
							handle: user.value.handle,
							displayName: user.value.displayName,
							expiresAt: now + TYPING_TTL_MS,
						})
						if (!hadTyper) changed = true
					}
				}
			} else if (options.typing === false && state.typers.delete(principal.userId)) {
				changed = true
			}
		}

		if (changed) {
			state.version += 1
			this.core.publishBus([`presence:${threadId}`])
		}
		return Result.ok(this.snapshot(threadId, now, principal.userId, anonymous))
	}

	async getState(
		principal: Principal,
		threadRef: string,
		options: Readonly<{ wait?: string; version?: string; signal?: AbortSignal }> = {},
	): Promise<ForumResult<PresenceState>> {
		const located = await this.core.locateThread(principal, threadRef)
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
			await this.core.waitBus(
				[`presence:${threadId}`],
				Math.min(waitSec * 1000, ACTIVITY_WAIT_MAX_MS),
				options.signal,
			)
		}
		return Result.ok(this.snapshot(threadId, Date.now(), principal.userId, anonymous))
	}
}
