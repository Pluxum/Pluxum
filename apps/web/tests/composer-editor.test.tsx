// The rich editor's extensions come from the running plugins' web entries (`editor`), loaded on
// demand with the editor, and use the suggestion popup the host lends them.
import { I18nProvider } from '@lingui/react'
import type { Extensions } from '@tiptap/core'
import { WebHostProvider } from '@pluxum/sdk/web'
import { act, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { createI18n } from '../app/lib/i18n'
import { webHostBridge } from '../app/lib/web-host'
import { loadWebPlugins, webPluginSpec } from '../app/lib/web-plugins'
import { useComposerEditorExtensions } from '../app/slots/slots'

beforeAll(loadWebPlugins)

function Probe(props: { onSeen: (value: ReturnType<typeof useComposerEditorExtensions>) => void }) {
	const value = useComposerEditorExtensions()
	useEffect(() => props.onSeen(value), [value, props])
	return null
}

describe('editor entries of the built-in plugins', () => {
	it('tags and posts hand the editor over lazily', () => {
		expect(typeof webPluginSpec('forum-tags')?.editor).toBe('function')
		expect(typeof webPluginSpec('forum-mentions')?.editor).toBe('function')
		expect(webPluginSpec('forum-reactions')?.editor).toBeUndefined()
	})

	it('builds its suggestion popups with the host', async () => {
		const host = await webHostBridge.loadEditorHost()
		const mentions = await webPluginSpec('forum-mentions')?.editor?.()
		const tags = await webPluginSpec('forum-tags')?.editor?.()
		const i18n = createI18n()
		expect(mentions?.extensions(i18n, host).map((extension) => extension.name)).toEqual([
			'forumMentions',
		])
		expect(tags?.extensions(i18n, host).map((extension) => extension.name)).toEqual(['forumTags'])
	})
})

describe('useComposerEditorExtensions', () => {
	let container: HTMLDivElement

	beforeEach(() => {
		Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
		container = document.createElement('div')
		document.body.append(container)
	})
	afterEach(() => container.remove())

	async function loadWith(uiSlots: ReadonlyArray<{ slot: string; extId: string }>) {
		let seen: ReturnType<typeof useComposerEditorExtensions> | undefined
		const router = createMemoryRouter(
			[
				{
					id: 'root',
					path: '/',
					loader: () => ({ meta: { uiSlots } }),
					Component: () => (
						<Probe
							onSeen={(value) => {
								seen = value
							}}
						/>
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
		const extensions: Extensions = (await seen?.load()) ?? []
		const key = seen?.key
		await act(async () => root.unmount())
		return { key, names: extensions.map((extension) => extension.name) }
	}

	it('collects the extensions of the plugins /meta lists in composer.editor', async () => {
		const { key, names } = await loadWith([
			{ slot: 'composer.editor', extId: 'forum-mentions' },
			{ slot: 'composer.editor', extId: 'forum-tags' },
			{ slot: 'home.sidebar', extId: 'forum-tags' },
		])
		expect(key).toBe('forum-mentions,forum-tags')
		expect(names).toEqual(['forumMentions', 'forumTags'])
	})

	it('leaves out a stopped plugin and one that has no editor entry', async () => {
		const { key, names } = await loadWith([
			{ slot: 'composer.editor', extId: 'forum-tags' },
			{ slot: 'composer.editor', extId: 'forum-unknown' },
			{ slot: 'post.footer', extId: 'forum-mentions' },
		])
		expect(key).toBe('forum-tags')
		expect(names).toEqual(['forumTags'])
		expect((await loadWith([])).names).toEqual([])
	})
})
