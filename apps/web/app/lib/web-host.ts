// The host side of `@pluxum/sdk/web`'s bridge: plugin components reach the viewer, the thread on
// screen, plugin actions and post shortcuts through these, never through app internals.
import type { ExtActionState, PostHotkey, ThreadHref, WebHostBridge } from '@pluxum/sdk/web'
import { useHotkey } from '@tanstack/react-hotkeys'
import { useRouteLoaderData } from 'react-router'

import { FoldListButton, useOpenThreadRef, useStageLinks } from '../components/stage/stage'
import { ThreadList } from '../components/forum/rows'
import type { loader as rootLoader } from '../root'
import type { loader as forumStageLoader } from '../routes/forum-stage'
import { useComposerOptions } from './composer-options'
import { useExtAction } from './ext-action'
import { isExtensionRunning } from './extensions'
import { appHotkeys } from './hotkeys'
import { useUnreadMessages } from './messages'
import { useIsTargetPost } from './target-post'
import { useThreadContext } from './thread-context'

function useHostViewer() {
	return useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer ?? null
}

function useHostMeta() {
	return useRouteLoaderData<typeof rootLoader>('root')?.meta ?? null
}

function useHostExtensionRunning(extId: string): boolean {
	return isExtensionRunning(useRouteLoaderData<typeof rootLoader>('root')?.meta, extId)
}

function useHostExtAction(extId: string): ExtActionState {
	const action = useExtAction(extId)
	return {
		submit: action.submit,
		busy: action.busy,
		error: action.error,
		data: action.data,
		state: action.state,
		json: action.json,
	}
}

function useHostPostHotkey(
	id: PostHotkey,
	run: () => void,
	options: Readonly<{ enabled: boolean }>,
): void {
	// Every floor registers the shortcut; only the target's is on.
	useHotkey(appHotkeys[id], run, { enabled: options.enabled, conflictBehavior: 'allow' })
}

/** What the stage's category list holds for this viewer; empty outside the forum stage. */
function useHostStageCategories() {
	return useRouteLoaderData<typeof forumStageLoader>('routes/forum-stage')?.categories ?? []
}

function useHostThreadHref(): ThreadHref {
	return useStageLinks().detail
}

/** The editor's pieces load on demand: Tiptap's suggestion code is not for pages without a text box. */
function loadEditorHost() {
	return import('../components/composer/editor-host').then((module) => module.editorHost)
}

/** One bridge for the whole page, so plugin hooks keep their order across renders. */
export const webHostBridge: WebHostBridge = Object.freeze({
	useViewer: useHostViewer,
	useMeta: useHostMeta,
	useComposerOptions,
	useExtensionRunning: useHostExtensionRunning,
	useThread: useThreadContext,
	useExtAction: useHostExtAction,
	useIsTargetPost,
	usePostHotkey: useHostPostHotkey,
	ThreadList,
	useThreadHref: useHostThreadHref,
	useOpenThreadRef,
	FoldListButton,
	useMessagesUnread: useUnreadMessages,
	useWeatherCategories: useHostStageCategories,
	useForksBoards: useHostStageCategories,
	loadEditorHost,
})
