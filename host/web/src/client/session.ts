import {
	createRuntimeManagementClient,
	type RuntimeManagementClient,
} from '@pluxel/services/management/client'
import {
	createRuntimeSessionClient,
	type RuntimeSessionClient,
} from '@pluxel/services/management/session'

export type SessionState =
	| Readonly<{ kind: 'loading' }>
	| Readonly<{ kind: 'ready'; client: RuntimeManagementClient }>
	| Readonly<{ kind: 'denied' }>
	| Readonly<{ kind: 'closed'; message: string }>

type Listener = (state: SessionState) => void

/** More invalidations than this within the window stop the automatic reconnects. */
const RECONNECT_LIMIT = 5
const RECONNECT_WINDOW_MS = 10_000

/**
 * The same native Cap'n Web session the Workbench shell opens. Access is the Host's: loopback peers
 * are admitted directly, anyone else needs the registered access provider.
 *
 * While Workbench is enabled, every session carries it, so a plugin with Workbench pages restarting
 * invalidates the whole session. That is routine here: open a new one and keep the page.
 */
function openSessions() {
	let state: SessionState = { kind: 'loading' }
	let generation = 0
	let current: RuntimeSessionClient | undefined
	let invalidations: number[] = []
	const listeners = new Set<Listener>()
	const set = (next: SessionState) => {
		state = next
		for (const listener of listeners) listener(state)
	}

	const connect = () => {
		const id = ++generation
		let invalidated = false
		const session = createRuntimeSessionClient({
			// An invalidation disposes the socket before the observer runs; wait to tell them apart.
			onBroken: (error) =>
				setTimeout(() => {
					if (id !== generation || invalidated) return
					console.error('Management session broke', error)
					set({ kind: 'closed', message: '连接已断开' })
				}),
		})
		current = session
		const observe = () => {
			invalidated = true
			if (id !== generation) return
			const now = Date.now()
			invalidations = [...invalidations.filter((at) => now - at < RECONNECT_WINDOW_MS), now]
			if (invalidations.length > RECONNECT_LIMIT) {
				set({ kind: 'closed', message: '会话频繁失效' })
				return
			}
			// Closely spaced publication changes settle before the next bootstrap.
			setTimeout(connect, 300)
		}
		void (async () => {
			try {
				const bootstrap = await session.bootstrap(observe)
				if (id !== generation) return
				set(
					bootstrap.kind === 'authentication-required'
						? { kind: 'denied' }
						: { kind: 'ready', client: createRuntimeManagementClient(bootstrap.management) },
				)
			} catch {
				if (id === generation && !invalidated) set({ kind: 'closed', message: '无法连接后台' })
			}
		})()
	}
	connect()

	return {
		get: () => state,
		subscribe: (listener: Listener) => {
			listeners.add(listener)
			return () => listeners.delete(listener)
		},
		dispose: () => {
			generation++
			current?.[Symbol.dispose]()
		},
	}
}

export const session = openSessions()
