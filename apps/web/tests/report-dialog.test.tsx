// The report dialog (`forum-moderation`, `post.actions`): a preset reason starts a line of its own,
// so what the member adds is never run on from it in the moderation queue.
import { I18nProvider } from '@lingui/react'
import type { PostDto } from '@pluxum/domain'
import type { MenuItem } from '@pluxum/ui'
import { WebHostProvider } from '@pluxum/sdk/web'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { createI18n } from '../app/lib/i18n'
import { webHostBridge } from '../app/lib/web-host'
import { loadWebPlugins, webPluginSpec } from '../app/lib/web-plugins'

beforeAll(loadWebPlugins)

describe('report dialog', () => {
	let container: HTMLDivElement

	beforeEach(() => {
		Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
		container = document.createElement('div')
		document.body.append(container)
	})
	afterEach(() => {
		container.remove()
		document.body.replaceChildren()
	})

	it('puts the member’s own words on the line below a preset reason', async () => {
		const raw = webPluginSpec('forum-moderation')?.slots?.['post.actions']
		if (typeof raw !== 'function') throw new Error('forum-moderation serves no post.actions')
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- checked above; the props are the slot's own
		const Report = raw as React.ComponentType<Record<string, unknown>>
		const items: Array<readonly MenuItem[]> = []
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only `id` and `deleted` matter here
		const post = { id: 'p1', number: 2, deleted: false, ext: {} } as unknown as PostDto
		const meta = {
			uiSlots: [],
			viewer: { user: { id: 'u-me', handle: 'me', displayName: 'Me' }, roles: [], permissions: [] },
		}
		const router = createMemoryRouter(
			[
				{
					id: 'root',
					path: '/',
					loader: () => ({ meta }),
					Component: () => (
						<Report post={post} setMenuItems={(next: readonly MenuItem[]) => items.push(next)} />
					),
				},
			],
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
		const open = items.at(-1)?.[0]
		expect(open?.label).toBe('举报')
		await act(async () => open?.onAction())

		const preset = [...document.body.querySelectorAll('button')].find((button) =>
			button.textContent?.includes('垃圾广告或恶意推广'),
		)
		expect(preset).toBeDefined()
		await act(async () => preset?.click())

		const field = document.body.querySelector('textarea')
		expect(field?.value).toBe('垃圾广告或恶意推广\n')
		// The preset still shows as chosen, and the caret waits below it.
		expect(preset?.className).toContain('font-bold')
		expect(document.activeElement).toBe(field)
		expect(field?.selectionStart).toBe(field?.value.length)
		await act(async () => root.unmount())
	})
})
