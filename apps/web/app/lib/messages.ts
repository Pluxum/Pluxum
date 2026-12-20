// Private messages (Pluxum Messages) in the browser: one live connection per tab. A long poll runs
// while anything on the page listens (the rail and drawer badges, the inbox page of
// `@pluxum/social`, which reaches it through the host bridge); it carries the conversation that is
// open, so its new messages arrive at once, and it keeps the unread count.
import type { MessagesLiveMessage } from '@pluxum/sdk/web'
import { useEffect, useRef, useSyncExternalStore } from 'react'

export const MESSAGES_EXT_ID = 'forum-messages'
const BASE = `/api/forum/ext/${MESSAGES_EXT_ID}`
const POLL_WAIT = 25

type PollResult = Readonly<{
	seq: number
	messages: MessagesLiveMessage[]
	changed: boolean
	unread: number
}>

// ── The live connection ───────────────────────────────────────────────────

type Listener = () => void
type MessageListener = (messages: readonly MessagesLiveMessage[]) => void

type MessagesConnection = 'connected' | 'reconnecting'

const state = {
	unread: 0,
	seq: 0,
	/** Bumped whenever anything arrived: lists reload on it. */
	version: 0,
	open: undefined as string | undefined,
	connection: 'connected' as MessagesConnection,
}
const listeners = new Set<Listener>()
const messageListeners = new Set<MessageListener>()
let subscribers = 0
let controller: AbortController | null = null

function emit(): void {
	for (const listener of listeners) listener()
}

function waitForVisible(signal: AbortSignal): Promise<void> {
	if (typeof document === 'undefined' || document.visibilityState === 'visible') {
		return Promise.resolve()
	}
	return new Promise((resolve) => {
		const onVisible = () => {
			if (document.visibilityState === 'visible' || signal.aborted) {
				document.removeEventListener('visibilitychange', onVisible)
				signal.removeEventListener('abort', onAbort)
				resolve()
			}
		}
		const onAbort = () => {
			document.removeEventListener('visibilitychange', onVisible)
			resolve()
		}
		document.addEventListener('visibilitychange', onVisible)
		signal.addEventListener('abort', onAbort, { once: true })
	})
}

async function loop(signal: AbortSignal): Promise<void> {
	let wait = 0
	let failures = 0
	while (!signal.aborted) {
		if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
			// oxlint-disable-next-line no-await-in-loop -- pause polling while the tab is hidden.
			await waitForVisible(signal)
			if (signal.aborted) return
			wait = 0
		}
		const query = new URLSearchParams({ since: String(state.seq), wait: String(wait) })
		if (state.open !== undefined) query.set('conversation', state.open)
		try {
			// oxlint-disable-next-line no-await-in-loop -- one poll at a time is the point.
			const response = await fetch(`${BASE}/poll?${query}`, {
				headers: { accept: 'application/json' },
				signal,
			})
			// Signed out or the plugin stopped: nothing to keep up with.
			if (response.status === 401 || response.status === 404) {
				if (state.connection !== 'connected') {
					state.connection = 'connected'
					emit()
				}
				return
			}
			if (!response.ok) throw new Error(`poll: ${response.status}`)
			// oxlint-disable-next-line no-await-in-loop, typescript/no-unsafe-type-assertion -- see above; the API checks the shape.
			const result = (await response.json()) as PollResult
			failures = 0
			const changed = result.changed && result.seq > state.seq
			state.seq = Math.max(state.seq, result.seq)
			if (result.unread !== state.unread || changed || state.connection !== 'connected') {
				state.unread = result.unread
				state.connection = 'connected'
				if (changed) state.version += 1
				emit()
			}
			if (result.messages.length > 0) {
				for (const listener of messageListeners) listener(result.messages)
			}
			wait = POLL_WAIT
		} catch {
			if (signal.aborted) return
			failures += 1
			if (state.connection !== 'reconnecting') {
				state.connection = 'reconnecting'
				emit()
			}
			// oxlint-disable-next-line no-await-in-loop -- backing off before the next try.
			await new Promise((resolve) => setTimeout(resolve, Math.min(30_000, 1000 * 2 ** failures)))
		}
	}
}

function startLoop(): void {
	controller?.abort()
	controller = new AbortController()
	void loop(controller.signal)
}

function subscribe(listener: Listener): () => void {
	listeners.add(listener)
	subscribers += 1
	if (subscribers === 1) startLoop()
	return () => {
		listeners.delete(listener)
		subscribers -= 1
		if (subscribers === 0) {
			controller?.abort()
			controller = null
		}
	}
}

/** Seeds the polling cursor from loader data so cold-starting skips already-fetched history. */
export function seedSeq(seq: number): void {
	if (seq > state.seq) state.seq = seq
}

/** Called after something changed the count here (reading, sending). */
export function setUnread(unread: number): void {
	if (unread === state.unread) return
	state.unread = unread
	emit()
}

/** Whether live message polling is currently connected or retrying after an error. */
export function useMessagesConnectionState(): MessagesConnection {
	return useSyncExternalStore(
		subscribe,
		() => state.connection,
		() => 'connected',
	)
}

/** The signed-in member's unread messages, kept live. `enabled` false: no connection. */
export function useUnreadMessages(enabled: boolean): number {
	return useSyncExternalStore(
		enabled ? subscribe : () => () => undefined,
		() => (enabled ? state.unread : 0),
		() => 0,
	)
}

/** A number that grows whenever a message arrived anywhere: lists refetch on it. `enabled` false opens no connection. */
export function useMessagesVersion(enabled = true): number {
	return useSyncExternalStore(
		enabled ? subscribe : () => () => undefined,
		() => (enabled ? state.version : 0),
		() => 0,
	)
}

/** Marks a conversation as the one on screen, and hands its new messages to `onMessages`. */
export function useOpenConversation(
	conversationId: string,
	initialSeq: number,
	onMessages: (messages: readonly MessagesLiveMessage[]) => void,
): void {
	const onMessagesRef = useRef(onMessages)
	useEffect(() => {
		onMessagesRef.current = onMessages
	}, [onMessages])

	useEffect(() => {
		seedSeq(initialSeq)
		state.open = conversationId
		// The poll in flight carries the previous conversation; ask again with this one.
		if (controller !== null) startLoop()
		const listener: MessageListener = (incoming) => {
			const mine = incoming.filter((message) => message.conversationId === conversationId)
			if (mine.length > 0) onMessagesRef.current(mine)
		}
		messageListeners.add(listener)
		const unsubscribe = subscribe(() => undefined)
		return () => {
			messageListeners.delete(listener)
			if (state.open === conversationId) state.open = undefined
			unsubscribe()
		}
	}, [conversationId, initialSeq])
}
