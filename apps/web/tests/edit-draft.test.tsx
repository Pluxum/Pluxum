// Editing a post with a draft of it on the server: a draft of the version being edited comes back
// and says so; one written over an older version is only offered, so saving cannot undo what
// changed in between.
import type { PostDto } from '@pluxum/domain'
import { I18nProvider } from '@lingui/react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, data, RouterProvider, useLoaderData } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { EditPost } from '../app/components/forum/post'
import { createI18n } from '../app/lib/i18n'

const EDITED = '2026-12-20T00:00:00.000Z'
const LATER = '2026-12-21T00:00:00.000Z'

const postOf = (body: string, editedAt: string): PostDto =>
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the fields the editor reads.
	({ id: 'p1', body, bodyHtml: body, bodyFormat: 'plain', editedAt }) as unknown as PostDto

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)))

function Page() {
	const { post } = useLoaderData<{ post: PostDto }>()
	return <EditPost post={post} bodyMax={undefined} onDone={() => {}} />
}

describe('editing a post that has a draft', () => {
	let container: HTMLDivElement
	let root: Root
	let current: PostDto
	let draft: { body: string; base: string | null }
	let saves: Array<{ key: string; body: string; base?: string }>
	let submitted: Array<Record<string, string>>

	beforeEach(() => {
		Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
		container = document.createElement('div')
		document.body.append(container)
		root = createRoot(container)
		current = postOf('current text', EDITED)
		saves = []
		submitted = []
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: unknown, init?: RequestInit) => {
				if (String(url).includes('/forum-drafts/save')) {
					saves.push(JSON.parse(typeof init?.body === 'string' ? init.body : ''))
					return Response.json({})
				}
				return Response.json({ key: 'edit:p1', updatedAt: EDITED, ...draft })
			}),
		)
	})
	afterEach(async () => {
		await act(async () => root.unmount())
		container.remove()
		vi.unstubAllGlobals()
	})

	async function open() {
		const router = createMemoryRouter(
			[
				{
					id: 'root',
					path: '/',
					loader: () => ({ meta: { content: { format: 'plain' }, uiSlots: [] }, post: current }),
					action: async ({ request }) => {
						const form = await request.formData()
						submitted.push(
							Object.fromEntries(
								[...form].map(([name, value]) => [name, typeof value === 'string' ? value : '']),
							),
						)
						if (form.get('baseEditedAt') === current.editedAt) return { ok: true }
						return data({ error: 'edited meanwhile', conflict: true }, { status: 409 })
					},
					HydrateFallback: () => null,
					Component: Page,
				},
			],
			{ initialEntries: ['/'] },
		)
		await act(async () => {
			root.render(
				<I18nProvider i18n={createI18n()}>
					<RouterProvider router={router} />
				</I18nProvider>,
			)
		})
		await settle()
		return router
	}
	const box = () => container.querySelector('textarea')
	const button = (text: string) =>
		[...container.querySelectorAll('button')].find((item) => item.textContent === text)
	const press = async (text: string) => {
		await act(async () => button(text)?.click())
		await settle()
	}

	it('restores a draft of this version, says so, and can go back', async () => {
		draft = { body: 'my change', base: EDITED }
		await open()
		expect(box()?.value).toBe('my change')
		expect(container.textContent).toContain('已恢复上次没保存的修改')

		await press('用当前版本')
		expect(box()?.value).toBe('current text')
		expect(container.textContent).not.toContain('已恢复上次没保存的修改')
		// The draft goes with it, rather than being saved again as the post's own text.
		await act(async () => root.unmount())
		root = createRoot(container)
		expect(saves.at(-1)).toMatchObject({ key: 'edit:p1', body: '' })
	})

	it.each([['2026-12-01T00:00:00.000Z'], [null]])(
		'only offers a draft of another version (%s)',
		async (base) => {
			draft = { body: 'old change', base }
			await open()
			expect(box()?.value).toBe('current text')
			expect(container.textContent).toContain('没有自动填入')

			await press('填入那份修改')
			expect(box()?.value).toBe('old change')
			expect(container.textContent).not.toContain('没有自动填入')
		},
	)

	it('drops the offered draft when told to', async () => {
		draft = { body: 'old change', base: null }
		await open()
		await press('丢弃')
		expect(box()?.value).toBe('current text')
		expect(saves).toEqual([{ key: 'edit:p1', body: '' }])
	})

	it('keeps the version it was opened on, and saves over a newer one only when asked again', async () => {
		draft = { body: 'my change', base: EDITED }
		const router = await open()
		current = postOf('their change', LATER)
		await act(() => router.revalidate())
		await settle()
		expect(box()?.value).toBe('my change')

		await press('保存')
		expect(submitted.map((form) => form['baseEditedAt'])).toEqual([EDITED])
		expect(container.querySelector('details')?.textContent).toContain('their change')
		expect(box()?.value).toBe('my change')
		expect(button('用当前版本')).toBeUndefined()

		await press('保存')
		expect(submitted.at(-1)).toMatchObject({ baseEditedAt: LATER, body: 'my change' })
	})

	it('loads the newer version when the save was refused over it', async () => {
		draft = { body: '', base: null }
		await open()
		current = postOf('their change', LATER)
		await press('保存')
		expect(container.querySelector('details')?.textContent).toContain('their change')
		expect(box()?.value).toBe('current text')
	})
})
