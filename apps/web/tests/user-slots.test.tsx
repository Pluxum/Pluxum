// The profile and header slots of @pluxum/{social,notifications}/web, drawn through the host
// bridge with the forum API stubbed: who sees what, and the unread count of the live connection.
import { I18nProvider } from '@lingui/react'
import { webPlugins as notificationsPlugins } from '@pluxum/notifications/web'
import { webPlugins as socialPlugins } from '@pluxum/social/web'
import type { MetaDto, UserDto, UserProfileDto } from '@pluxum/domain'
import { WebHostProvider, type WebPluginSpec } from '@pluxum/sdk/web'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, type ComponentType, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createI18n } from '../app/lib/i18n'
import { webHostBridge } from '../app/lib/web-host'

const ann: UserDto = { id: 'u1', handle: 'ann', displayName: 'Ann' }
const bob: UserDto = { id: 'u2', handle: 'bob', displayName: 'Bob' }

const specs: Readonly<Record<string, WebPluginSpec>> = {
	...notificationsPlugins,
	...socialPlugins,
}

/** A slot component by extension and slot; the test states the props the slot hands it. */
function component<Props extends object>(extId: string, slot: string): ComponentType<Props> {
	const found = specs[extId]?.slots?.[slot]
	if (typeof found !== 'function') throw new Error(`${extId} has no ${slot} component`)
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- spec slots are untyped; each call names its slot's props
	return found as ComponentType<Props>
}

function profileOf(user: UserDto): UserProfileDto {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the components read only `profile.user`
	return { user } as UserProfileDto
}

function metaOf(viewer: UserDto | null): MetaDto {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the bridge reads only `viewer` and `extensions`
	return { viewer: { user: viewer }, extensions: [], uiSlots: [] } as unknown as MetaDto
}

type Handler = (url: URL, init: RequestInit | undefined) => unknown

describe('user-facing slots of follows, mail, push and messages', () => {
	let container: HTMLDivElement
	const calls: string[] = []
	let handlers: Record<string, Handler> = {}

	beforeEach(() => {
		Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
		container = document.createElement('div')
		document.body.append(container)
		calls.length = 0
		handlers = {}
		vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
			const url = new URL(input, 'http://localhost')
			calls.push(`${init?.method ?? 'GET'} ${url.pathname}`)
			const handler = handlers[url.pathname]
			if (handler === undefined) return Promise.resolve(Response.json(null, { status: 404 }))
			const body = handler(url, init)
			if (body instanceof Promise) return body
			return Promise.resolve(Response.json(body))
		})
	})
	afterEach(() => {
		vi.unstubAllGlobals()
		container.remove()
	})

	async function render(viewer: UserDto | null, node: ReactNode) {
		const router = createMemoryRouter(
			[{ id: 'root', path: '/', loader: () => ({ meta: metaOf(viewer) }), Component: () => node }],
			{ initialEntries: ['/'] },
		)
		const root = createRoot(container)
		await act(async () => {
			root.render(
				<I18nProvider i18n={createI18n()}>
					<QueryClientProvider client={new QueryClient()}>
						<WebHostProvider bridge={webHostBridge}>
							<RouterProvider router={router} />
						</WebHostProvider>
					</QueryClientProvider>
				</I18nProvider>,
			)
		})
		// Let the stubbed requests and the queries they feed finish.
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 30))
		})
		return root
	}

	it('registers each extension with its slots', () => {
		expect(Object.keys(specs['forum-follows']?.slots ?? {}).toSorted()).toEqual([
			'category.header',
			'user.header',
			'user.profile.tabs',
		])
		expect(Object.keys(specs['forum-mail']?.slots ?? {})).toEqual(['user.profile.tabs'])
		expect(Object.keys(specs['forum-push']?.slots ?? {})).toEqual(['user.profile.tabs'])
		expect(Object.keys(specs['forum-messages']?.slots ?? {}).toSorted()).toEqual([
			'shell.actions',
			'user.header',
			'user.profile.tabs',
		])
	})

	it('follows: counts and a follow button for another member, none for oneself', async () => {
		const UserFollow = component<{ user: UserDto; compact: boolean }>(
			'forum-follows',
			'user.header',
		)
		const followed = {
			...bob,
			ext: { 'forum-follows': { followers: 5, following: 2, followed: false } },
		}
		const root = await render(
			ann,
			<>
				<UserFollow user={followed} compact={false} />
				<UserFollow user={{ ...ann, ext: followed.ext }} compact={false} />
			</>,
		)
		expect(container.textContent).toContain('粉丝')
		expect(container.querySelectorAll('button')).toHaveLength(1)
		expect(container.querySelector('button')?.textContent).toContain('关注')
		await act(async () => root.unmount())
	})

	it('follows: the notice setting is for the owner of the profile only', async () => {
		handlers['/api/forum/ext/forum-follows/settings'] = () => ({ notify: true })
		const Settings = component<{ profile: UserProfileDto }>('forum-follows', 'user.profile.tabs')
		const root = await render(
			ann,
			<>
				<Settings profile={profileOf(ann)} />
				<Settings profile={profileOf(bob)} />
			</>,
		)
		expect(container.querySelectorAll('section')).toHaveLength(1)
		expect(container.querySelector<HTMLInputElement>('input[type=checkbox]')?.checked).toBe(true)
		expect(calls).toEqual(['GET /api/forum/ext/forum-follows/settings'])
		await act(async () => root.unmount())
	})

	it('mail: lists the mail languages and hides itself while mail is off', async () => {
		const Settings = component<{ profile: UserProfileDto }>('forum-mail', 'user.profile.tabs')
		handlers['/api/forum/ext/forum-mail/address'] = () => ({
			available: true,
			email: 'ann@example.com',
			enabled: true,
			locale: null,
		})
		const on = await render(ann, <Settings profile={profileOf(ann)} />)
		expect([...container.querySelectorAll('option')].map((option) => option.textContent)).toEqual([
			'站点默认语言',
			'简体中文',
			'English',
		])
		expect(container.textContent).toContain('ann@example.com')
		await act(async () => on.unmount())

		handlers['/api/forum/ext/forum-mail/address'] = () => ({
			available: false,
			email: null,
			enabled: false,
			locale: null,
		})
		const off = await render(ann, <Settings profile={profileOf(ann)} />)
		expect(container.querySelector('section')).toBeNull()
		await act(async () => off.unmount())
	})

	it('push: draws nothing on another member’s profile and where push is unsupported', async () => {
		const Settings = component<{ profile: UserProfileDto }>('forum-push', 'user.profile.tabs')
		const root = await render(
			ann,
			<>
				<Settings profile={profileOf(bob)} />
				<Settings profile={profileOf(ann)} />
			</>,
		)
		// happy-dom has no service worker, so this browser is "unsupported": the section tells so.
		expect(container.querySelectorAll('section')).toHaveLength(1)
		expect(calls).toEqual([])
		await act(async () => root.unmount())
	})

	it('messages: the inbox button shows the live unread count, the 「私信」 button starts a chat', async () => {
		let polls = 0
		handlers['/api/forum/ext/forum-messages/poll'] = () => {
			polls += 1
			if (polls === 1) return { seq: 1, messages: [], changed: false, unread: 3 }
			return new Promise<Response>(() => undefined)
		}
		handlers['/api/forum/ext/forum-messages/settings'] = () => ({ allow: 'following' })
		handlers['/api/forum/ext/forum-messages/blocks'] = () => ({ items: [] })
		handlers['/api/forum/ext/forum-messages/block-state'] = () => ({ blocked: false })
		const InboxButton = component<{ meta: MetaDto | null }>('forum-messages', 'shell.actions')
		const MessageButton = component<{ user: UserDto; compact: boolean }>(
			'forum-messages',
			'user.header',
		)
		const Settings = component<{ profile: UserProfileDto }>('forum-messages', 'user.profile.tabs')
		const root = await render(
			ann,
			<>
				<InboxButton meta={metaOf(ann)} />
				<MessageButton user={ann} compact={false} />
				<MessageButton user={bob} compact={false} />
				<Settings profile={profileOf(ann)} />
			</>,
		)
		const inbox = container.querySelector('a[href="/messages"]')
		expect(inbox?.getAttribute('aria-label')).toBe('私信（3 条未读）')
		expect(inbox?.textContent).toBe('3')
		// Only the other member gets the message and block buttons.
		expect(container.querySelectorAll('button')).toHaveLength(2)
		expect(container.querySelector('select')?.value).toBe('following')
		await act(async () => root.unmount())
	})

	it('messages: no inbox button and no connection for a visitor', async () => {
		const InboxButton = component<{ meta: MetaDto | null }>('forum-messages', 'shell.actions')
		const root = await render(null, <InboxButton meta={metaOf(null)} />)
		expect(container.querySelector('a')).toBeNull()
		expect(calls).toEqual([])
		await act(async () => root.unmount())
	})
})
