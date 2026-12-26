// Who draws a replaceable component, on the ops page.
import { I18nProvider } from '@lingui/react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { ModuleUpkeep } from '../app/components/admin/module-upkeep'
import { createI18n } from '../app/lib/i18n'
import { registerWebPlugin } from '../app/lib/web-plugins'

const requests: Array<{ url: string; body: unknown }> = []
let container: HTMLDivElement
let root: Root

beforeEach(() => {
	Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
	container = document.createElement('div')
	document.body.append(container)
	root = createRoot(container)
	requests.length = 0
	vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
		requests.push({ url, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null })
		return Response.json({ ok: true })
	})
})

afterEach(async () => {
	await act(async () => root.unmount())
	container.remove()
	vi.unstubAllGlobals()
})

async function open(extensions: string[], replacements: Record<string, string | null> = {}) {
	const router = createMemoryRouter(
		[
			{
				id: 'root',
				path: '/',
				loader: () => ({ meta: { extensions, replacements } }),
				HydrateFallback: () => null,
				children: [
					{
						path: 'admin/ops',
						element: (
							<ModuleUpkeep
								core={{
									id: 'core',
									status: 'running',
									enabled: true,
									configValue: { site: { name: 'Mine' }, replacements },
									configRevision: 7,
								}}
								safetyList={null}
								sudo={{ active: true, remainingMs: 60_000, methods: ['password'] }}
								sudoCallback={null}
							/>
						),
					},
				],
			},
		],
		{ initialEntries: ['/admin/ops'] },
	)
	await act(async () => {
		root.render(
			<I18nProvider i18n={createI18n()}>
				<RouterProvider router={router} />
			</I18nProvider>,
		)
	})
}

const picker = () => container.querySelector<HTMLSelectElement>('select[name="Avatar"]')

async function choose(value: string) {
	const select = picker()
	if (!select) throw new Error('no picker')
	await act(async () => {
		select.value = value
		select.dispatchEvent(new Event('change', { bubbles: true }))
	})
}

it('saves the choice next to the rest of the core settings', async () => {
	registerWebPlugin('choice-a', { replace: { Avatar: () => null } })
	registerWebPlugin('choice-b', { replace: { Avatar: () => null } })
	await open(['choice-b', 'choice-a'], { PostBody: 'x' })
	expect(picker()?.value).toBe('')
	expect([...(picker()?.options ?? [])].map((option) => option.textContent)).toEqual([
		'自动（choice-a）',
		'内置',
		'choice-a',
		'choice-b',
	])
	await choose('choice-b')
	await choose(':built-in')
	await choose('')
	expect(requests.every(({ url }) => url.endsWith('/admin/plugins/core/config'))).toBe(true)
	expect(requests.map(({ body }) => body)).toEqual(
		[{ PostBody: 'x', Avatar: 'choice-b' }, { PostBody: 'x', Avatar: null }, { PostBody: 'x' }].map(
			(replacements) => ({
				value: { site: { name: 'Mine' }, replacements },
				expectedRevision: 7,
			}),
		),
	)
})

it('keeps a chosen extension that stopped in the list', async () => {
	registerWebPlugin('choice-a', { replace: { Avatar: () => null } })
	await open(['choice-a'], { Avatar: 'gone' })
	expect(picker()?.selectedOptions[0]?.textContent).toBe('gone（未运行）')
})

it('shows no choices without an offer', async () => {
	await open([])
	expect(container.textContent).not.toContain('界面组件')
})
