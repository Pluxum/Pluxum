// A topic row keeps its flags (pinned, locked, what extensions add) apart from its title: the
// group of flags carries the gap itself, since each flag's own margin is zeroed inside it.
import { I18nProvider } from '@lingui/react'
import type { ThreadDto, UserDto } from '@pluxum/domain'
import { WebHostProvider } from '@pluxum/sdk/web'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { ThreadList } from '../app/components/forum/rows'
import { createI18n } from '../app/lib/i18n'
import { webHostBridge } from '../app/lib/web-host'

const ANN: UserDto = { id: 'u-ann', handle: 'ann', displayName: 'Ann' }

function threadOf(pinned: boolean): ThreadDto {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the fields the row reads
	return {
		id: 't1',
		ref: 't1',
		kind: 'topic',
		title: 'A solved question',
		author: ANN,
		pinned,
		locked: false,
		replyCount: 2,
		createdAt: '2026-12-01T00:00:00.000Z',
		lastPostAt: '2026-12-02T00:00:00.000Z',
		ext: {},
	} as unknown as ThreadDto
}

describe('thread row flags', () => {
	let container: HTMLDivElement
	beforeEach(() => {
		Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
		container = document.createElement('div')
		document.body.append(container)
	})
	afterEach(() => container.remove())

	async function render(thread: ThreadDto) {
		const router = createMemoryRouter(
			[
				{
					id: 'root',
					path: '/',
					loader: () => ({ meta: { extensions: [], uiSlots: [] } }),
					Component: () => <ThreadList items={[thread]} hrefOf={() => '/t/t1'} />,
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
		return root
	}

	function flagGroup(): Element | null | undefined {
		return container.querySelector('a[data-thread-link]')?.previousElementSibling
	}

	it('puts a gap after the flags that precede the title', async () => {
		const root = await render(threadOf(true))
		const group = flagGroup()
		expect(group?.textContent).toContain('置顶')
		expect(group?.className).toContain('not-empty:mr-1.5')
		await act(async () => root.unmount())
	})

	it('has no group content, so no gap, for a row without flags', async () => {
		const root = await render(threadOf(false))
		expect(flagGroup()?.childElementCount).toBe(0)
		await act(async () => root.unmount())
	})
})
