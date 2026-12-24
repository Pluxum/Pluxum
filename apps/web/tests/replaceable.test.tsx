// The six replaceable host components: the built-in one when nothing replaces it, the replacement
// of a running extension, and the built-in again when the replacement throws; plus which
// extension wins when several replace the same component.
import { I18nProvider } from '@lingui/react'
import type { PostDto, RoleDto, ThreadDto, UserDto } from '@pluxum/domain'
import {
	REPLACEABLE_COMPONENTS,
	WebHostProvider,
	type ReplaceableComponent,
	type ReplaceableComponentProps,
	type ReplacementProps,
	type WebPluginSpec,
} from '@pluxum/sdk/web'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { PostCard } from '../app/components/forum/post'
import { UserBadge } from '../app/components/forum/role-manager'
import { ThreadList } from '../app/components/forum/rows'
import { UserAvatar } from '../app/components/forum/user-avatar'
import { createI18n } from '../app/lib/i18n'
import {
	pickReplacement,
	replacementOffers,
	resetReplaceableWarnings,
} from '../app/lib/replaceable'
import { webHostBridge } from '../app/lib/web-host'
import { registerWebPlugin } from '../app/lib/web-plugins'
import { ComposerToolbarSlots } from '../app/slots/slots'

const ANN: UserDto = {
	id: '6f9619ff-8b86-4011-b42d-00c04fc964ff',
	handle: 'ann',
	displayName: 'Ann Author',
}
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the fields these components read
const POST = {
	id: 'p1',
	threadId: 't1',
	number: 3,
	parentId: null,
	replyTo: null,
	author: ANN,
	body: 'hello',
	bodyHtml: '<p>hello body</p>',
	bodyFormat: 'markdown',
	createdAt: '2026-12-01T00:00:00.000Z',
	editedAt: null,
	deleted: false,
	can: { edit: false, delete: false },
	ext: {},
} as unknown as PostDto
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the fields these components read
const THREAD = {
	id: 't1',
	ref: 't1',
	kind: 'topic',
	title: 'A thread title',
	author: ANN,
	pinned: false,
	locked: false,
	replyCount: 2,
	createdAt: '2026-12-01T00:00:00.000Z',
	lastPostAt: '2026-12-02T00:00:00.000Z',
	ext: {},
} as unknown as ThreadDto
const ROLE: RoleDto = { id: 'moderator', name: '版主', weight: 5, color: null, badge: true }

/** How to draw one component, and what only its built-in implementation draws. */
type Case = Readonly<{
	name: ReplaceableComponent
	/** Extra `/meta` data (the toolbar's built-in draws the buttons slots fill). */
	meta?: Readonly<Record<string, unknown>>
	setup?: () => void
	node: () => ReactNode
	builtIn: string
}>

const CASES: readonly Case[] = [
	{
		name: 'PostBody',
		node: () => (
			<ul>
				<PostCard
					post={POST}
					number={3}
					byThreadAuthor={false}
					opening={false}
					threadTitle="A thread title"
					bodyMax={undefined}
				/>
			</ul>
		),
		builtIn: '.post-body[data-post-id="p1"]',
	},
	{
		name: 'Avatar',
		node: () => <UserAvatar user={ANN} />,
		builtIn: 'img',
	},
	{
		name: 'UserBadge',
		node: () => <UserBadge role={ROLE} label="版主" />,
		builtIn: 'span.inline-flex',
	},
	{
		name: 'PostHeader',
		node: () => (
			<ul>
				<PostCard
					post={POST}
					number={3}
					byThreadAuthor
					opening={false}
					threadTitle="A thread title"
					bodyMax={undefined}
				/>
			</ul>
		),
		builtIn: 'a[href="#post-3"]',
	},
	{
		name: 'ThreadListItem',
		node: () => <ThreadList items={[THREAD]} hrefOf={() => '/t/t1'} />,
		builtIn: 'a[data-thread-link]',
	},
	{
		name: 'Composer.Toolbar',
		meta: { uiSlots: [{ slot: 'composer.toolbar', extId: 'fixture-toolbar-button' }] },
		setup: () =>
			registerWebPlugin('fixture-toolbar-button', {
				slots: { 'composer.toolbar': () => <button type="button">built-in toolbar button</button> },
			}),
		node: () => <ComposerToolbarSlots insert={() => undefined} opening={false} />,
		builtIn: 'button',
	},
]

/** A replacement that wraps the built-in one, so both can be seen at once. */
function wrapping<K extends ReplaceableComponent>() {
	return function Wrapping({ Default, ...props }: ReplacementProps<K>) {
		return (
			<div data-replaced>
				{/* oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the rest props are the component's own */}
				<Default {...(props as unknown as ReplaceableComponentProps[K])} />
			</div>
		)
	}
}

function throwing() {
	return function Throwing(): ReactNode {
		throw new Error('replacement failed')
	}
}

/** Registers a spec that replaces `name` and returns its extension ID. */
function register(extId: string, name: ReplaceableComponent, component: unknown): string {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- fixtures; the typed table is the SDK's
	const replace = { [name]: component } as unknown as WebPluginSpec['replace']
	registerWebPlugin(extId, { replace })
	return extId
}

describe('replaceable components', () => {
	let container: HTMLDivElement
	let root: Root | undefined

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
		resetReplaceableWarnings()
	})
	afterEach(async () => {
		await act(async () => root?.unmount())
		root = undefined
		container.remove()
		vi.restoreAllMocks()
	})

	async function render(extensions: readonly string[], testCase: Case) {
		testCase.setup?.()
		const meta = { extensions, uiSlots: [], viewer: { user: null, roles: [] }, ...testCase.meta }
		const router = createMemoryRouter(
			[{ id: 'root', path: '/', loader: () => ({ meta }), Component: () => testCase.node() }],
			{ initialEntries: ['/'] },
		)
		root = createRoot(container)
		await act(async () => {
			root?.render(
				<I18nProvider i18n={createI18n()}>
					<WebHostProvider bridge={webHostBridge}>
						<RouterProvider router={router} />
					</WebHostProvider>
				</I18nProvider>,
			)
		})
	}

	it('covers every replaceable component', () => {
		expect(CASES.map((c) => c.name).toSorted()).toEqual([...REPLACEABLE_COMPONENTS].toSorted())
	})

	async function forEachCase(check: (testCase: Case, slug: string) => Promise<void>) {
		await CASES.reduce(async (prev, testCase) => {
			await prev
			const slug = testCase.name.replaceAll('.', '-').toLowerCase()
			await check(testCase, slug)
			await act(async () => root?.unmount())
			root = undefined
		}, Promise.resolve())
	}

	it('draws the built-in component when no extension replaces it', async () => {
		await forEachCase(async (testCase) => {
			await render([], testCase)
			expect(container.querySelector(testCase.builtIn)).not.toBeNull()
			expect(container.querySelector('[data-replaced]')).toBeNull()
		})
	})

	it('ignores replacements whose extension is not running', async () => {
		await forEachCase(async (testCase, slug) => {
			register(`fixture-${slug}-stopped`, testCase.name, wrapping())
			await render(['some-other-extension'], testCase)
			expect(container.querySelector('[data-replaced]')).toBeNull()
			expect(container.querySelector(testCase.builtIn)).not.toBeNull()
		})
	})

	it('draws the replacement of a running extension, with the built-in as Default', async () => {
		await forEachCase(async (testCase, slug) => {
			const extId = register(`fixture-${slug}-wrap`, testCase.name, wrapping())
			await render([extId], testCase)
			const replaced = container.querySelector('[data-replaced]')
			expect(replaced).not.toBeNull()
			expect(replaced?.querySelector(testCase.builtIn)).not.toBeNull()
		})
	})

	it('falls back to the built-in component when a replacement throws', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => undefined)
		await forEachCase(async (testCase, slug) => {
			const extId = register(`fixture-${slug}-throw`, testCase.name, throwing())
			await render([extId], testCase)
			expect(container.querySelector('[data-replaced]')).toBeNull()
			expect(container.querySelector('[data-plugin-error]')).toBeNull()
			expect(container.querySelector(testCase.builtIn)).not.toBeNull()
		})
	})

	it('replaces the content, not only wraps it', async () => {
		const extId = register(
			'fixture-avatar-own',
			'Avatar',
			({ user }: ReplacementProps<'Avatar'>) => <b data-replaced>{user.handle}</b>,
		)
		await render([extId], CASES[1])
		expect(container.querySelector('[data-replaced]')?.textContent).toBe('ann')
		expect(container.querySelector('img')).toBeNull()
	})

	describe('several extensions replacing the same component', () => {
		it('picks the extension ID that sorts first, whatever order they run or registered in', () => {
			const late = register('fixture-conflict-b', 'PostBody', wrapping())
			const early = register('fixture-conflict-a', 'PostBody', wrapping())
			for (const running of [
				[late, early],
				[early, late],
			]) {
				const picked = pickReplacement('PostBody', running)
				expect(picked?.extId).toBe('fixture-conflict-a')
				expect(picked?.overridden).toEqual(['fixture-conflict-b'])
			}
			expect(pickReplacement('PostBody', [late])?.extId).toBe('fixture-conflict-b')
			expect(pickReplacement('PostBody', [late])?.overridden).toEqual([])
			expect(pickReplacement('PostBody', [])).toBeUndefined()
			expect(pickReplacement('PostBody', undefined)).toBeUndefined()
		})

		it('follows the choice of the site owner', () => {
			const a = register('fixture-choice-a', 'PostBody', wrapping())
			const b = register('fixture-choice-b', 'PostBody', wrapping())
			const pick = (choice: string | null) =>
				pickReplacement('PostBody', [a, b], { PostBody: choice })
			expect(pick(b)).toMatchObject({ extId: b, overridden: [] })
			expect(pick(null)).toBeUndefined()
			// The chosen extension no longer runs: back to the automatic pick.
			expect(pick('gone')).toMatchObject({ extId: a, overridden: [b] })
			expect(pickReplacement('PostBody', [a, b], { Avatar: b })?.extId).toBe(a)
			expect(replacementOffers([b, a])).toEqual([{ name: 'PostBody', extIds: [a, b] }])
		})

		it('renders the winner and names the conflict once', async () => {
			const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
			const winner = register('fixture-render-a', 'Avatar', () => <b data-winner>a</b>)
			const loser = register('fixture-render-b', 'Avatar', () => <b data-loser>b</b>)
			const avatars = {
				...CASES[1],
				node: () => (
					<>
						<UserAvatar user={ANN} />
						<UserAvatar user={ANN} />
					</>
				),
			}
			await render([loser, winner], avatars)
			expect(container.querySelectorAll('[data-winner]')).toHaveLength(2)
			expect(container.querySelector('[data-loser]')).toBeNull()
			expect(warn).toHaveBeenCalledTimes(1)
			expect(String(warn.mock.calls[0]?.[0])).toContain('"fixture-render-a"')
			expect(String(warn.mock.calls[0]?.[0])).toContain('"fixture-render-b"')
		})
	})
})
