// What the host app hands frontend plugins: the viewer, the thread on screen, plugin actions and
// post shortcuts. Plugins call these hooks instead of importing app internals (which the
// isolation lint refuses). The host provides one bridge object for the whole page.
import type { ThreadDetailDto, ViewerDto } from '@pluxum/domain'
import { createContext, createElement, useContext, type Context, type ReactNode } from 'react'

export type JsonPrimitive = string | number | boolean | null
export type JsonValue =
	| JsonPrimitive
	| readonly JsonValue[]
	| { readonly [key: string]: JsonValue | undefined }
export type JsonObject = { readonly [key: string]: JsonValue | undefined }

/** A plugin action submitted through the host, which reloads page data once it is done. */
export interface ExtActionState {
	readonly submit: (action: string, payload: JsonObject) => void
	readonly busy: boolean
	/** The localized error of the last submission, while idle. */
	readonly error: string | undefined
	readonly data: unknown
	readonly state: 'idle' | 'loading' | 'submitting'
	/** The payload on its way, for optimistic display; undefined while idle. */
	readonly json: unknown
}

export type ThreadOnScreen = Pick<ThreadDetailDto, 'thread' | 'can'>

/** Shortcuts that act on the floor under the pointer (or holding the focus). */
export type PostHotkey = 'post.like' | 'post.accept'

export interface WebHostBridge {
	readonly useViewer: () => ViewerDto | null
	readonly useThread: () => ThreadOnScreen | null
	readonly useExtAction: (extId: string) => ExtActionState
	readonly useIsTargetPost: (floor: number) => boolean
	readonly usePostHotkey: (
		id: PostHotkey,
		run: () => void,
		options: Readonly<{ enabled: boolean }>,
	) => void
}

const IDLE_ACTION: ExtActionState = Object.freeze({
	submit: () => undefined,
	busy: false,
	error: undefined,
	data: undefined,
	state: 'idle',
	json: undefined,
})

/** Outside a host (tests, storybook-like renders): nothing signed in, nothing on screen. */
const DETACHED_BRIDGE: WebHostBridge = Object.freeze({
	useViewer: () => null,
	useThread: () => null,
	useExtAction: () => IDLE_ACTION,
	useIsTargetPost: () => false,
	usePostHotkey: () => undefined,
})

export const WebHostContext: Context<WebHostBridge> = createContext<WebHostBridge>(DETACHED_BRIDGE)

/** The host passes one bridge, created once at module level, so hook order never changes. */
export function WebHostProvider(props: {
	readonly bridge: WebHostBridge
	readonly children: ReactNode
}): ReactNode {
	return createElement(WebHostContext.Provider, { value: props.bridge }, props.children)
}

export function useViewer(): ViewerDto | null {
	// oxlint-disable-next-line react/hooks -- The host supplies one fixed bridge for the page's lifetime.
	return useContext(WebHostContext).useViewer()
}

export function useThread(): ThreadOnScreen | null {
	// oxlint-disable-next-line react/hooks -- The host supplies one fixed bridge for the page's lifetime.
	return useContext(WebHostContext).useThread()
}

export function useExtAction(extId: string): ExtActionState {
	// oxlint-disable-next-line react/hooks -- The host supplies one fixed bridge for the page's lifetime.
	return useContext(WebHostContext).useExtAction(extId)
}

export function useIsTargetPost(floor: number): boolean {
	// oxlint-disable-next-line react/hooks -- The host supplies one fixed bridge for the page's lifetime.
	return useContext(WebHostContext).useIsTargetPost(floor)
}

export function usePostHotkey(
	id: PostHotkey,
	run: () => void,
	options: Readonly<{ enabled: boolean }>,
): void {
	// oxlint-disable-next-line react/hooks -- The host supplies one fixed bridge for the page's lifetime.
	useContext(WebHostContext).usePostHotkey(id, run, options)
}
