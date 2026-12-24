// The root ErrorBoundary replaces App, providers included, while its shell still mounts the slots
// of running extensions.
import { I18nProvider } from '@lingui/react'
import { PluxumUiProvider } from '@pluxum/ui'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { beforeAll, expect, it } from 'vitest'

import { createI18n } from '../app/lib/i18n'
import { loadWebPlugins } from '../app/lib/web-plugins'
import { ErrorBoundary } from '../app/root'

beforeAll(loadWebPlugins)

it('draws the error page with the slots that query', async () => {
	Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
	const container = document.createElement('div')
	document.body.append(container)
	const meta = {
		uiSlots: [{ slot: 'shell.notice', extId: 'forum-digest' }],
		viewer: { user: null, roles: [], permissions: [], can: {}, following: {} },
		auth: { loginAvailable: false },
		search: { available: false },
		links: [],
	}
	const router = createMemoryRouter([
		{
			id: 'root',
			path: '/',
			loader: () => ({ meta }),
			Component: () => {
				throw new Error('boom')
			},
			ErrorBoundary: () => <ErrorBoundary error={new Error('boom')} params={{}} />,
		},
	])
	const root = createRoot(container)
	await act(async () => {
		root.render(
			<I18nProvider i18n={createI18n()}>
				<PluxumUiProvider timeZone="UTC">
					<RouterProvider router={router} />
				</PluxumUiProvider>
			</I18nProvider>,
		)
	})

	expect(container.textContent).toContain('出错了')
	expect(container.textContent).not.toContain('forum-digest')
	await act(async () => root.unmount())
	container.remove()
})
