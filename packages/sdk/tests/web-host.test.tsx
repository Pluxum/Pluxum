// @vitest-environment happy-dom
import { act, useContext, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { i18n } from '@lingui/core'
import type { MetaDto } from '@pluxum/domain'
import { describe, expect, expectTypeOf, it } from 'vitest'
import {
	FoldListButton,
	useComposerOptions,
	useExtensionRunning,
	useMessagesConnectionState,
	useMessagesUnread,
	useMessagesVersion,
	useMeta,
	useOpenMessagesConversation,
	UserAvatar,
	useSetMessagesUnread,
	QuotesComposer,
	useNotificationsNarrow,
	useNotificationsUnread,
	useQuotesPreview,
	NotificationsUserAvatar,
	ThreadList,
	useOpenThreadRef,
	useThreadHref,
	WebHostContext,
	WebHostProvider,
	defineWebPlugin,
	REPLACEABLE_COMPONENTS,
	type ReplaceableComponentProps,
	type ReplacementProps,
	type WebHostBridge,
	type WebPluginReplacements,
} from '../src/web'

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)

const NOOP = () => undefined
const DETACHED_OPTIONS: ReturnType<typeof useComposerOptions> = {
	inProvider: false,
	scheduleMode: 'none',
	hasPoll: false,
	hasBounty: false,
	hasLive: false,
	anonymous: false,
	title: '',
	setScheduleMode: NOOP,
	setHasPoll: NOOP,
	setHasBounty: NOOP,
	setHasLive: NOOP,
	setAnonymous: NOOP,
	setTitle: NOOP,
}

const HOSTED_META: MetaDto = {
	viewer: {
		user: null,
		roles: ['guest'],
		permissions: [],
		can: { manageCategories: false, manageRoles: false, postNote: false },
		following: { available: false, any: false },
	},
	auth: { loginAvailable: true, provider: true, providerLabel: null, password: false },
	search: { available: false },
	limits: {
		categoryNameMax: 1,
		threadTitleMax: 1,
		postBodyMax: 1,
		noteBodyMax: 1,
		displayNameMax: 1,
		handleMax: 1,
	},
	content: { format: 'markdown' },
	stream: null,
	ghostUserId: null,
	roleList: [],
	uiSlots: [],
	extensions: [],
	replacements: {},
	site: {
		name: 'Hosted',
		tagline: '',
		description: '',
		defaultTheme: 'nord',
		brand: { logo: null, icon: null, social: null },
	},
	footer: { groups: [], icons: [], notes: [], siteLinks: true },
}

function Probe() {
	const href = useThreadHref()
	return (
		<div data-probe>
			<span data-href>{href('1001-a')}</span>
			<span data-floor>{href('1001-a', 3)}</span>
			<span data-open>{String(useOpenThreadRef())}</span>
			<span data-meta>{String(useMeta()?.site.name)}</span>
			<span data-compose>{String(useComposerOptions().inProvider)}</span>
			<span data-running>{String(useExtensionRunning('forum-solved'))}</span>
			<ThreadList items={[]} hrefOf={() => ''} />
			<FoldListButton />
			<span data-quote>{useQuotesPreview({ ref: '1001-a', floor: null })?.title ?? 'none'}</span>
			<QuotesComposer name="comment" label="c" />
			<span data-unread>{useNotificationsUnread()}</span>
			<span data-narrow>{String(useNotificationsNarrow())}</span>
			<NotificationsUserAvatar user={{ id: 'u1', handle: 'a', displayName: 'A' }} size="sm" />
		</div>
	)
}

function Unread({ enabled }: { enabled: boolean }) {
	return <span data-unread>{useMessagesUnread(enabled)}</span>
}

function Live() {
	const setUnread = useSetMessagesUnread()
	useOpenMessagesConversation('c1', 7, () => undefined)
	return (
		<span
			data-live
			data-version={useMessagesVersion()}
			data-state={useMessagesConnectionState()}
			onClick={() => setUnread(3)}
		>
			<UserAvatar user={{ id: 'u1', handle: 'a', displayName: 'A' }} />
		</span>
	)
}

function mount(node: React.ReactNode) {
	const container = document.createElement('div')
	document.body.append(container)
	const root = createRoot(container)
	act(() => root.render(node))
	return {
		container,
		unmount() {
			act(() => root.unmount())
			container.remove()
		},
	}
}

function Grab(props: { onBridge: (bridge: WebHostBridge) => void }) {
	const current = useContext(WebHostContext)
	useEffect(() => props.onBridge(current), [current, props])
	return null
}

describe('@pluxum/sdk/web list bridge', () => {
	it('falls back to plain thread links and draws nothing outside a host', () => {
		const view = mount(<Probe />)
		expect(view.container.querySelector('[data-href]')?.textContent).toBe('/t/1001-a')
		expect(view.container.querySelector('[data-floor]')?.textContent).toBe('/t/1001-a/3')
		expect(view.container.querySelector('[data-open]')?.textContent).toBe('undefined')
		expect(view.container.querySelector('[data-running]')?.textContent).toBe('false')
		expect(view.container.querySelector('[data-meta]')?.textContent).toBe('undefined')
		expect(view.container.querySelector('[data-compose]')?.textContent).toBe('false')
		expect(view.container.querySelector('[data-quote]')?.textContent).toBe('none')
		expect(view.container.querySelector('[data-composer]')).toBeNull()
		expect(view.container.querySelector('[data-unread]')?.textContent).toBe('0')
		expect(view.container.querySelector('[data-narrow]')?.textContent).toBe('false')
		expect(view.container.querySelector('[data-avatar]')).toBeNull()
		view.unmount()
	})

	it('hands the host the plugin props and its hooks', () => {
		const bridge: WebHostBridge = {
			useViewer: () => null,
			useExtensionRunning: (extId) => extId === 'forum-solved',
			useMeta: () => HOSTED_META,
			useComposerOptions: () => ({ ...DETACHED_OPTIONS, inProvider: true }),
			useThread: () => null,
			useExtAction: () => {
				throw new Error('unused')
			},
			useIsTargetPost: () => false,
			usePostHotkey: () => undefined,
			ThreadList: (props) => <ul data-list={props.items.length} data-class={props.className} />,
			useThreadHref: () => (ref) => `/tags/a/t/${ref}?order=new`,
			useOpenThreadRef: () => '7',
			FoldListButton: () => <button data-fold type="button" />,
			useQuotesPreview: (target) =>
				target.ref === '1001-a'
					? { title: 'T', category: null, author: 'A', replies: 2, excerpt: 'e' }
					: undefined,
			QuotesComposer: (props) => <textarea data-composer={props.name} />,
			useNotificationsUnread: () => 5,
			useNotificationsNarrow: () => true,
			NotificationsUserAvatar: (props) => <i data-avatar={props.user.id} data-size={props.size} />,
			useMessagesUnread: () => 0,
			useMessagesVersion: () => 0,
			useMessagesConnectionState: () => 'connected',
			useOpenMessagesConversation: NOOP,
			setMessagesUnread: NOOP,
			SidePanes: (props) => <section>{props.children}</section>,
			setSidePanel: NOOP,
			UserAvatar: () => null,
			useWeatherCategories: () => [],
			useForksBoards: () => [],
			loadEditorHost: () => Promise.resolve({ createSuggestionExtension: () => () => [] }),
		}
		const view = mount(
			<WebHostProvider bridge={bridge}>
				<Probe />
			</WebHostProvider>,
		)
		expect(view.container.querySelector('[data-href]')?.textContent).toBe(
			'/tags/a/t/1001-a?order=new',
		)
		expect(view.container.querySelector('[data-open]')?.textContent).toBe('7')
		expect(view.container.querySelector('[data-running]')?.textContent).toBe('true')
		expect(view.container.querySelector('[data-meta]')?.textContent).toBe('Hosted')
		expect(view.container.querySelector('[data-compose]')?.textContent).toBe('true')
		expect(view.container.querySelector('[data-list="0"]')).not.toBeNull()
		expect(view.container.querySelector('[data-fold]')).not.toBeNull()
		expect(view.container.querySelector('[data-quote]')?.textContent).toBe('T')
		expect(view.container.querySelector('[data-composer="comment"]')).not.toBeNull()
		expect(view.container.querySelector('[data-unread]')?.textContent).toBe('5')
		expect(view.container.querySelector('[data-narrow]')?.textContent).toBe('true')
		expect(view.container.querySelector('[data-avatar="u1"]')?.getAttribute('data-size')).toBe('sm')
		view.unmount()
	})

	it('lends the editor no pieces outside a host', async () => {
		let bridge: WebHostBridge | undefined
		const view = mount(
			<Grab
				onBridge={(current) => {
					bridge = current
				}}
			/>,
		)
		const editor = await bridge?.loadEditorHost()
		const popup = editor?.createSuggestionExtension({
			name: 'probe',
			char: '@',
			disallowBefore: /x$/u,
			ariaLabel: () => 'probe',
			items: () => Promise.resolve([]),
			renderItem: () => ({ primary: '', secondary: '' }),
			linkFor: () => ({ text: '', href: '/' }),
		})
		expect(popup?.(i18n)).toEqual([])
		view.unmount()
	})

	it('hands a plugin the unread private messages, none outside a host', () => {
		let detached: WebHostBridge | undefined
		const outside = mount(
			<>
				<Unread enabled />
				<Grab
					onBridge={(current) => {
						detached = current
					}}
				/>
			</>,
		)
		expect(outside.container.querySelector('[data-unread]')?.textContent).toBe('0')
		outside.unmount()
		if (detached === undefined) throw new Error('no bridge')
		const bridge: WebHostBridge = {
			...detached,
			useMessagesUnread: (enabled) => (enabled ? 4 : 0),
		}
		const hosted = mount(
			<WebHostProvider bridge={bridge}>
				<Unread enabled />
				<Unread enabled={false} />
			</WebHostProvider>,
		)
		expect(
			[...hosted.container.querySelectorAll('[data-unread]')].map((node) => node.textContent),
		).toEqual(['4', '0'])
		hosted.unmount()
	})

	it('hands a plugin the live messages connection, quiet outside a host', () => {
		const opened: string[] = []
		const sets: number[] = []
		const outside = mount(<Live />)
		const quiet = outside.container.querySelector('[data-live]')
		expect(quiet?.getAttribute('data-version')).toBe('0')
		expect(quiet?.getAttribute('data-state')).toBe('connected')
		expect(quiet?.querySelector('i')).toBeNull()
		act(() => {
			quiet?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
		})
		outside.unmount()

		let detached: WebHostBridge | undefined
		const grab = mount(
			<Grab
				onBridge={(current) => {
					detached = current
				}}
			/>,
		)
		grab.unmount()
		if (detached === undefined) throw new Error('no bridge')
		const bridge: WebHostBridge = {
			...detached,
			useMessagesVersion: () => 9,
			useMessagesConnectionState: () => 'reconnecting',
			useOpenMessagesConversation: (id, seq) => void opened.push(`${id}:${seq}`),
			setMessagesUnread: (unread) => void sets.push(unread),
			UserAvatar: (props) => <i data-avatar={props.user.id} />,
		}
		const hosted = mount(
			<WebHostProvider bridge={bridge}>
				<Live />
			</WebHostProvider>,
		)
		const live = hosted.container.querySelector('[data-live]')
		expect(live?.getAttribute('data-version')).toBe('9')
		expect(live?.getAttribute('data-state')).toBe('reconnecting')
		expect(live?.querySelector('[data-avatar="u1"]')).not.toBeNull()
		expect(opened).toContain('c1:7')
		act(() => {
			live?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
		})
		expect(sets).toEqual([3])
		hosted.unmount()
	})
})

describe('replaceable component types', () => {
	it('types each replacement by the component it replaces, with the built-in as Default', () => {
		expectTypeOf<keyof ReplaceableComponentProps>().toEqualTypeOf<
			(typeof REPLACEABLE_COMPONENTS)[number]
		>()
		expectTypeOf<ReplacementProps<'Avatar'>['Default']>().toEqualTypeOf<
			React.ComponentType<ReplaceableComponentProps['Avatar']>
		>()
		const spec = defineWebPlugin({
			replace: {
				Avatar: ({ user, Default }) => (user.handle === 'ann' ? null : <Default user={user} />),
				'Composer.Toolbar': ({ opening }) => (opening ? <b /> : null),
			},
		})
		expectTypeOf(spec.replace).toExtend<WebPluginReplacements | undefined>()
		// @ts-expect-error -- `Avatar` receives a user, not a post
		defineWebPlugin({ replace: { Avatar: ({ post }: { post: unknown }) => <b>{String(post)}</b> } })
		// @ts-expect-error -- only the six replaceable components take a replacement
		defineWebPlugin({ replace: { Sidebar: () => null } })
	})
})
