// The web entries of attachments, bounty, annotations and agents: which slots each registers, and
// how their components behave through the host bridge (viewer, thread on screen, running extensions).
import { I18nProvider } from '@lingui/react'
import { webPlugins as annotations } from '@pluxum/annotations/web'
import { webPlugins as attachments } from '@pluxum/attachments/web'
import { webPlugins as bounty } from '@pluxum/bounty/web'
import type { PostDto } from '@pluxum/domain'
import { WebHostProvider } from '@pluxum/sdk/web'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { createI18n } from '../app/lib/i18n'
import { webHostBridge } from '../app/lib/web-host'
import { loadWebPlugins, webPluginSpec } from '../app/lib/web-plugins'

beforeAll(loadWebPlugins)

const SLOTS: Readonly<Record<string, readonly string[]>> = {
	'forum-attachments': ['post.footer', 'composer.toolbar', 'user.profile.tabs'],
	'forum-bounty': [
		'composer.toolbar',
		'post.actions',
		'thread.badges',
		'post.after',
		'user.header',
		'user.profile.tabs',
	],
	'forum-annotations': ['thread.header', 'post.footer', 'thread.view'],
	'forum-agents': [
		'user.header',
		'user.profile.tabs',
		'thread.sidebar',
		'post.actions',
		'composer.toolbar',
	],
}

const Footer = attachments['forum-attachments'].slots['post.footer']
const Upload = attachments['forum-attachments'].slots['composer.toolbar']
const BountyToggle = bounty['forum-bounty'].slots['composer.toolbar']
const AnnotationsToggle = annotations['forum-annotations'].slots['thread.header']

const AUTHOR = { id: 'u-ann', handle: 'ann', displayName: 'Ann' }

function postWith(ext: PostDto['ext'], bodyHtml = '<p>hi</p>'): PostDto {
	return {
		id: 'p1',
		threadId: 't1',
		number: 1,
		parentId: null,
		replyTo: null,
		author: AUTHOR,
		body: 'hi',
		bodyHtml,
		bodyFormat: 'markdown',
		createdAt: '2026-12-01T00:00:00.000Z',
		editedAt: null,
		deleted: false,
		can: { edit: false, delete: false },
		ext,
	}
}

const viewer = (permissions: string[]) => ({
	viewer: { user: AUTHOR, roles: [], permissions, can: {}, following: {} },
	extensions: [],
	uiSlots: [],
})

describe('web entries of the composer-facing plugins', () => {
	it('serve their slots by extension ID', () => {
		for (const [extId, slots] of Object.entries(SLOTS)) {
			const registered = webPluginSpec(extId)?.slots ?? {}
			expect({ extId, slots: Object.keys(registered).toSorted() }).toEqual({
				extId,
				slots: [...slots].toSorted(),
			})
			for (const component of Object.values(registered)) expect(typeof component).toBe('function')
		}
	})

	describe('rendered through the host bridge', () => {
		let container: HTMLDivElement

		beforeEach(() => {
			// The upload button asks the plugin for its limits; no request leaves the test.
			vi.stubGlobal(
				'fetch',
				vi.fn(() => Promise.resolve(new Response('{}', { status: 404 }))),
			)
			Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
			container = document.createElement('div')
			document.body.append(container)
		})
		afterEach(() => {
			container.remove()
			vi.unstubAllGlobals()
		})

		async function render(meta: unknown, node: React.ReactNode) {
			const router = createMemoryRouter(
				[{ id: 'root', path: '/', loader: () => ({ meta }), Component: () => node }],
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
			return root
		}

		it('attachments: download cards for files and the upload button only with the permission', async () => {
			const post = postWith({
				'forum-attachments': {
					items: [
						{
							id: 'a1',
							url: '/api/forum/ext/forum-attachments/files/a1',
							filename: 'notes.pdf',
							contentType: 'application/pdf',
							size: 2048,
							isImage: false,
						},
						{
							// Not the plugin's own endpoint: dropped.
							id: 'a2',
							url: 'https://evil.example/x.png',
							filename: 'x.png',
							contentType: 'image/png',
							size: 10,
							isImage: true,
						},
					],
				},
			})
			const allowed = await render(
				viewer(['attachments.upload']),
				<>
					<Footer post={post} />
					<Upload insert={() => undefined} />
				</>,
			)
			expect(container.querySelector('[data-testid="post-attachments"]')?.textContent).toContain(
				'notes.pdf',
			)
			expect(container.querySelector('img')).toBeNull()
			expect(container.querySelector('input[type="file"]')).not.toBeNull()
			await act(async () => allowed.unmount())

			const denied = await render(viewer([]), <Upload insert={() => undefined} />)
			expect(container.querySelector('input[type="file"]')).toBeNull()
			await act(async () => denied.unmount())
		})

		it('bounty: the composer toggle needs a signed-in viewer and a topic', async () => {
			const guest = await render(
				{ viewer: { user: null, roles: [], permissions: [], can: {}, following: {} } },
				<BountyToggle opening openingKind="topic" />,
			)
			expect(container.textContent).toBe('')
			await act(async () => guest.unmount())

			const note = await render(viewer([]), <BountyToggle opening openingKind="note" />)
			expect(container.textContent).toBe('')
			await act(async () => note.unmount())
		})

		it('annotations: the toggle shows for signed-in readers only', async () => {
			const guest = await render(
				{ viewer: { user: null, roles: [], permissions: [], can: {}, following: {} } },
				<AnnotationsToggle />,
			)
			expect(container.querySelector('button')).toBeNull()
			await act(async () => guest.unmount())

			const member = await render(viewer([]), <AnnotationsToggle />)
			expect(container.querySelector('button')).not.toBeNull()
			await act(async () => member.unmount())
		})
	})
})
