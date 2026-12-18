// Slots the host mounts for what used to be direct imports of an extension's folder: the unverified
// notice above every page, a member's collections tab and the staff's ban panel.
import { I18nProvider } from '@lingui/react'
import type { UiSlotDto, UserProfileDto } from '@pluxum/domain'
import { WebHostProvider } from '@pluxum/sdk/web'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter, RouterProvider, useRouteLoaderData } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { createI18n } from '../app/lib/i18n'
import { webHostBridge } from '../app/lib/web-host'
import { loadWebPlugins } from '../app/lib/web-plugins'
import { ShellNoticeSlots, UserManageSlots, useHasProfileSection } from '../app/slots/slots'

beforeAll(loadWebPlugins)

const SELF = { id: 'u-me', handle: 'me', displayName: 'Me' }

function profileOf(userId: string): UserProfileDto {
	return {
		user: { id: userId, handle: 'ann', displayName: 'Ann' },
		roles: [],
		createdAt: '2026-12-01T00:00:00.000Z',
		threadCount: 0,
		postCount: 0,
		threads: { items: [], page: 1, pageSize: 20, total: 0 },
		noteCount: 0,
		can: { edit: false },
		ext: {},
		ghost: false,
	}
}

function RouteNotice() {
	const meta = useRouteLoaderData('root')?.meta ?? null
	return <ShellNoticeSlots meta={meta} className="probe" />
}

function HasCollections() {
	return <p data-has-collections={String(useHasProfileSection('collections'))} />
}

describe('host slots', () => {
	let container: HTMLDivElement

	beforeEach(() => {
		Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
		container = document.createElement('div')
		document.body.append(container)
	})
	afterEach(() => container.remove())

	async function render(uiSlots: UiSlotDto[], node: React.ReactNode, unverified = false) {
		const user = { ...SELF, ext: unverified ? { 'forum-accounts': { unverified: true } } : {} }
		const meta = {
			uiSlots,
			viewer: { user, roles: [], permissions: ['moderation.ban'], can: {}, following: {} },
		}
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
		return { meta, root }
	}

	it('shows the unverified notice in shell.notice only while forum-accounts runs', async () => {
		const running = await render(
			[{ slot: 'shell.notice', extId: 'forum-accounts' }],
			<RouteNotice />,
			true,
		)
		expect(container.textContent).toContain('验证邮箱后才能发帖和互动。')
		await act(async () => running.root.unmount())

		const stopped = await render([], <RouteNotice />, true)
		expect(container.textContent).not.toContain('验证邮箱后才能发帖和互动。')
		await act(async () => stopped.root.unmount())

		const verified = await render(
			[{ slot: 'shell.notice', extId: 'forum-accounts' }],
			<RouteNotice />,
		)
		expect(container.textContent).not.toContain('验证邮箱后才能发帖和互动。')
		await act(async () => verified.root.unmount())
	})

	it('offers the collections tab and the ban panel through their slots', async () => {
		const on = await render(
			[
				{ slot: 'user.profile.tabs', extId: 'forum-collections' },
				{ slot: 'user.manage', extId: 'forum-moderation' },
			],
			<>
				<HasCollections />
				<UserManageSlots profile={profileOf('u-ann')} />
			</>,
		)
		expect(container.querySelector('[data-has-collections="true"]')).not.toBeNull()
		expect(container.textContent).toContain('封禁状态管理')
		await act(async () => on.root.unmount())

		const off = await render(
			[],
			<>
				<HasCollections />
				<UserManageSlots profile={profileOf('u-ann')} />
			</>,
		)
		expect(container.querySelector('[data-has-collections="false"]')).not.toBeNull()
		expect(container.textContent).not.toContain('封禁状态管理')
		await act(async () => off.root.unmount())
	})
})
