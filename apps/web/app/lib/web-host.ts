// The host side of `@pluxum/sdk/web`'s bridge: plugin components reach the viewer, the thread on
// screen, plugin actions and post shortcuts through these, never through app internals.
import type {
	ExtActionState,
	PostHotkey,
	QuotesComposerProps,
	QuotesPreviewCard,
	QuotesPreviewTarget,
	ThreadHref,
	WebHostBridge,
} from '@pluxum/sdk/web'
import { useLingui } from '@lingui/react/macro'
import { localizedCategory } from '@pluxum/domain'
import { useHotkey } from '@tanstack/react-hotkeys'
import { useQuery } from '@tanstack/react-query'
import { createElement, lazy, Suspense } from 'react'
import { useRouteLoaderData } from 'react-router'

import { UserAvatar } from '../components/forum/user-avatar'
import { CARD_STALE_MS, loadCard, previewCacheKey } from '../components/hover/hover-cards'
import {
	FoldListButton,
	SidePanes,
	useOpenThreadRef,
	useStageLinks,
} from '../components/stage/stage'
import { openSidePanel } from '../components/shell/side-panel-state'
import { ThreadList } from '../components/forum/rows'
import type { loader as rootLoader } from '../root'
import type { loader as forumStageLoader } from '../routes/forum-stage'
import { useComposerOptions } from './composer-options'
import { useExtAction } from './ext-action'
import { isExtensionRunning } from './extensions'
import { appHotkeys } from './hotkeys'
import { NARROW_QUERY, useMediaQuery } from './media'
import {
	setUnread as setMessagesUnread,
	useMessagesConnectionState,
	useMessagesVersion,
	useOpenConversation,
	useUnreadMessages,
} from './messages'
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

function useHostQuotesPreview(target: QuotesPreviewTarget): QuotesPreviewCard | undefined {
	const full = { kind: 'thread', ref: target.ref, floor: target.floor } as const
	const card = useQuery({
		queryKey: ['hover-card', previewCacheKey(full)],
		queryFn: ({ signal }) => loadCard(full, signal),
		staleTime: CARD_STALE_MS,
		retry: false,
	}).data
	const { i18n } = useLingui()
	if (card?.kind !== 'thread') return undefined
	const category = card.category && localizedCategory(card.category, i18n.locale).name
	return { ...card, category }
}

/** The comment box is Tiptap's: it loads when a dialog first asks for it. */
const LazyComposer = lazy(() =>
	import('../components/composer/composer').then((module) => ({ default: module.Composer })),
)

function HostQuotesComposer(props: QuotesComposerProps) {
	return createElement(Suspense, { fallback: null }, createElement(LazyComposer, props))
}

function useHostNotificationsUnread(): number {
	return useRouteLoaderData<typeof rootLoader>('root')?.unreadNotifications ?? 0
}

function useHostNotificationsNarrow(): boolean {
	return useMediaQuery(NARROW_QUERY)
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
	SidePanes,
	setSidePanel: openSidePanel,
	useQuotesPreview: useHostQuotesPreview,
	QuotesComposer: HostQuotesComposer,
	useNotificationsUnread: useHostNotificationsUnread,
	useNotificationsNarrow: useHostNotificationsNarrow,
	NotificationsUserAvatar: UserAvatar,
	useMessagesUnread: useUnreadMessages,
	useMessagesVersion,
	useMessagesConnectionState,
	useOpenMessagesConversation: useOpenConversation,
	setMessagesUnread,
	UserAvatar,
	useWeatherCategories: useHostStageCategories,
	useForksBoards: useHostStageCategories,
	loadEditorHost,
})
