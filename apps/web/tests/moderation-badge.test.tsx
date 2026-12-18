// The count of reports waiting for staff, drawn as a badge on the moderation entry of the rail.
import { I18nProvider } from '@lingui/react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { Moon } from 'lucide-react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { RailNavItem } from '../app/components/shell/rail/rail-item'
import { createI18n } from '../app/lib/i18n'

describe('rail entry badge', () => {
	let container: HTMLDivElement
	beforeEach(() => {
		Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
		container = document.createElement('div')
		document.body.append(container)
	})
	afterEach(() => container.remove())

	async function render(badge: number | undefined, collapsed: boolean) {
		const router = createMemoryRouter(
			[
				{
					path: '/',
					Component: () => (
						<ul>
							<RailNavItem
								to="/moderation"
								icon={Moon}
								label="审核"
								active={false}
								badge={badge}
								badgeNoun="待处理"
								collapsed={collapsed}
							/>
						</ul>
					),
				},
			],
			{ initialEntries: ['/'] },
		)
		const root = createRoot(container)
		await act(async () => {
			root.render(
				<I18nProvider i18n={createI18n()}>
					<RouterProvider router={router} />
				</I18nProvider>,
			)
		})
		return root
	}

	it('shows the pending count, and names it in the folded entry', async () => {
		const root = await render(3, true)
		expect(container.querySelector('a')?.textContent).toContain('3')
		expect(container.querySelector('a')?.getAttribute('aria-label')).toBe('审核（3 条待处理）')
		await act(async () => root.unmount())
	})

	it('shows no badge when nothing waits', async () => {
		const root = await render(0, false)
		expect(container.querySelector('a')?.textContent).toBe('审核')
		await act(async () => root.unmount())
	})
})
