// Which slots each moved extension serves from its package's web entry, and what its plain
// components draw through the host bridge.
import { I18nProvider } from '@lingui/react'
import type { PostDto, ThreadDto } from '@pluxum/domain'
import { WebHostProvider } from '@pluxum/sdk/web'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { createI18n } from '../app/lib/i18n'
import { webHostBridge } from '../app/lib/web-host'
import { loadWebPlugins, webPluginSpec } from '../app/lib/web-plugins'

beforeAll(loadWebPlugins)

/** The extension IDs and slots that left `apps/web/app/slots` for their package. */
const SERVED: Readonly<Record<string, readonly string[]>> = {
	'forum-trust': ['thread.view', 'user.header', 'user.profile.tabs'],
	'forum-activitypub': ['user.profile.tabs'],
	'forum-digest': ['home.banner', 'user.profile.tabs'],
	'forum-accounts': ['shell.notice', 'user.profile.tabs'],
	'forum-anonymous': ['composer.toolbar', 'post.footer', 'thread.badges'],
	'forum-wiki': ['post.actions', 'post.footer', 'thread.badges'],
	'forum-live': ['composer.toolbar', 'post.actions', 'thread.badges', 'thread.header'],
	'forum-schedule': ['composer.toolbar', 'post.footer', 'thread.badges', 'user.profile.tabs'],
	'forum-polls': ['composer.toolbar', 'post.actions', 'post.footer', 'thread.badges'],
}

describe('moved slot extensions', () => {
	it.each(Object.entries(SERVED))('%s serves its slots from its web entry', (extId, slots) => {
		const served = webPluginSpec(extId)?.slots ?? {}
		expect(Object.keys(served).toSorted()).toEqual([...slots])
		for (const slot of slots) expect(typeof served[slot]).toBe('function')
	})
})

function threadOf(ext: Record<string, unknown>): ThreadDto {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only `ext` and the opening floor matter to these components
	return { id: 't1', ext } as unknown as ThreadDto
}

function postOf(number: number, ext: Record<string, unknown>): PostDto {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only `number` and `ext` matter to these components
	return { id: 'p1', number, ext } as unknown as PostDto
}

function slotOf(extId: string, name: string) {
	const raw = webPluginSpec(extId)?.slots?.[name]
	if (typeof raw !== 'function') throw new Error(`${extId} serves no ${name}`)
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- checked above; the props are the slot's own
	return raw as React.ComponentType<Record<string, unknown>>
}

describe('moved slot components', () => {
	let container: HTMLDivElement

	beforeEach(() => {
		Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
		container = document.createElement('div')
		document.body.append(container)
	})
	afterEach(() => container.remove())

	async function render(meta: unknown, node: React.ReactNode) {
		const router = createMemoryRouter(
			[{ id: 'root', path: '/', loader: () => ({ meta }), Component: () => node }],
			{ initialEntries: ['/'] },
		)
		const root = createRoot(container)
		await act(async () => {
			root.render(
				<I18nProvider i18n={createI18n()}>
					<WebHostProvider bridge={webHostBridge}>
						<RouterProvider router={router} />
					</WebHostProvider>
				</I18nProvider>,
			)
		})
		return root
	}

	it('draws the wiki and treehole markers only for threads that carry them', async () => {
		const Wiki = slotOf('forum-wiki', 'thread.badges')
		const WikiFooter = slotOf('forum-wiki', 'post.footer')
		const Anonymous = slotOf('forum-anonymous', 'thread.badges')
		const root = await render(
			null,
			<>
				<Wiki thread={threadOf({ 'forum-wiki': { wiki: true } })} />
				<Anonymous thread={threadOf({ 'forum-anonymous': { anonymous: true } })} />
				<WikiFooter post={postOf(1, { 'forum-wiki': { wiki: true } })} />
			</>,
		)
		expect(container.textContent).toContain('Wiki')
		expect(container.textContent).toContain('匿名树洞')
		expect(container.textContent).toContain('成员可直接编辑并保留修订历史')
		await act(async () => root.unmount())

		const none = await render(
			null,
			<>
				<Wiki thread={threadOf({})} />
				<Anonymous thread={threadOf({})} />
				<WikiFooter post={postOf(2, { 'forum-wiki': { wiki: true } })} />
			</>,
		)
		expect(container.textContent).toBe('')
		await act(async () => none.unmount())
	})

	it('offers the treehole toggle only to a signed-in member opening a topic', async () => {
		const Toggle = slotOf('forum-anonymous', 'composer.toolbar')
		const viewer = { user: { id: 'u1', handle: 'a', displayName: 'A' }, roles: [], permissions: [] }
		const on = await render({ uiSlots: [], viewer }, <Toggle opening openingKind="topic" />)
		expect(container.textContent).toContain('匿名树洞')
		await act(async () => on.unmount())

		const guest = await render(
			{ uiSlots: [], viewer: { ...viewer, user: null } },
			<Toggle opening openingKind="topic" />,
		)
		expect(container.textContent).toBe('')
		await act(async () => guest.unmount())

		const reply = await render({ uiSlots: [], viewer }, <Toggle opening={false} />)
		expect(container.textContent).toBe('')
		await act(async () => reply.unmount())
	})
})
