// The notification bell's bridge members on the host side, and the bell served from its package.
import { I18nProvider } from '@lingui/react'
import type { UserDto } from '@pluxum/domain'
import {
	NotificationsUserAvatar,
	useNotificationsNarrow,
	useNotificationsUnread,
	WebHostProvider,
} from '@pluxum/sdk/web'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { createI18n } from '../app/lib/i18n'
import { webHostBridge } from '../app/lib/web-host'
import { loadWebPlugins, webPluginSpec } from '../app/lib/web-plugins'

beforeAll(loadWebPlugins)

const ANN: UserDto = {
	id: '6f9619ff-8b86-4011-b42d-00c04fc964ff',
	handle: 'ann',
	displayName: 'Ann',
}

function Probe() {
	return (
		<div>
			<span data-unread>{useNotificationsUnread()}</span>
			<span data-narrow>{String(useNotificationsNarrow())}</span>
			<NotificationsUserAvatar user={ANN} size="sm" />
		</div>
	)
}

describe('notifications bridge members and bell', () => {
	let container: HTMLDivElement

	beforeEach(() => {
		// jsdom loads no images and calls each one complete, which reads as a failed one.
		vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(false)
		Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
		if (typeof window.matchMedia !== 'function') {
			Object.defineProperty(window, 'matchMedia', {
				configurable: true,
				value: (query: string) => ({
					media: query,
					matches: false,
					addEventListener: () => undefined,
					removeEventListener: () => undefined,
				}),
			})
		}
		container = document.createElement('div')
		document.body.append(container)
	})
	afterEach(() => container.remove())

	async function render(rootData: Record<string, unknown>, node: React.ReactNode) {
		const router = createMemoryRouter(
			[{ id: 'root', path: '/', loader: () => rootData, Component: () => node }],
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

	it('hands plugins the root unread count, the viewport and the host avatar', async () => {
		const root = await render({ meta: null, unreadNotifications: 4 }, <Probe />)
		expect(container.querySelector('[data-unread]')?.textContent).toBe('4')
		expect(container.querySelector('[data-narrow]')?.textContent).toBe('false')
		expect(container.innerHTML).toContain('<img')
		await act(async () => root.unmount())

		const none = await render({ meta: null }, <Probe />)
		expect(container.querySelector('[data-unread]')?.textContent).toBe('0')
		await act(async () => none.unmount())
	})

	it('draws the bell with its unread badge for a signed-in member only', async () => {
		const raw = webPluginSpec('forum-notifications')?.slots?.['shell.actions']
		if (typeof raw !== 'function') throw new Error('forum-notifications serves no bell')
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- checked above; the props are the slot's own
		const Bell = raw as React.ComponentType<{ meta: unknown }>
		const viewer = { user: ANN, roles: [], permissions: [] }

		const member = await render(
			{ meta: { uiSlots: [], viewer }, unreadNotifications: 120 },
			<Bell meta={{ uiSlots: [], viewer }} />,
		)
		expect(container.querySelector('[data-testid="notification-bell"]')).not.toBeNull()
		expect(container.querySelector('[data-testid="notification-unread-badge"]')?.textContent).toBe(
			'99+',
		)
		await act(async () => member.unmount())

		const guest = await render(
			{ meta: { uiSlots: [], viewer: { ...viewer, user: null } }, unreadNotifications: 3 },
			<Bell meta={{ uiSlots: [], viewer: { ...viewer, user: null } }} />,
		)
		expect(container.querySelector('[data-testid="notification-bell"]')).toBeNull()
		await act(async () => guest.unmount())
	})
})
