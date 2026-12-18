// The host side of the bridge members plugins share: meta, the new-topic modifiers and the
// extension list, read through `@pluxum/sdk/web` the way a plugin component does.
import { I18nProvider } from '@lingui/react'
import { useComposerOptions, useExtensionRunning, useMeta, WebHostProvider } from '@pluxum/sdk/web'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { ComposerOptionsProvider } from '../app/lib/composer-options'
import { createI18n } from '../app/lib/i18n'
import * as messages from '../app/lib/messages'
import { webHostBridge } from '../app/lib/web-host'
import { UserAvatar } from '../app/components/forum/user-avatar'

function Probe() {
	const meta = useMeta()
	const options = useComposerOptions()
	return (
		<ul>
			<li data-site>{meta === null ? 'none' : meta.site.name}</li>
			<li data-solved>{String(useExtensionRunning('forum-solved'))}</li>
			<li data-tags>{String(useExtensionRunning('forum-tags'))}</li>
			<li data-provider>{String(options.inProvider)}</li>
		</ul>
	)
}

describe('web host bridge: pages', () => {
	it("shares the host's one messages connection and member avatar with the inbox pages", () => {
		expect(webHostBridge.useMessagesVersion).toBe(messages.useMessagesVersion)
		expect(webHostBridge.useMessagesConnectionState).toBe(messages.useMessagesConnectionState)
		expect(webHostBridge.useOpenMessagesConversation).toBe(messages.useOpenConversation)
		expect(webHostBridge.setMessagesUnread).toBe(messages.setUnread)
		expect(webHostBridge.UserAvatar).toBe(UserAvatar)
	})
})

describe('web host bridge', () => {
	let container: HTMLDivElement

	beforeEach(() => {
		Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
		container = document.createElement('div')
		document.body.append(container)
	})
	afterEach(() => container.remove())

	async function render(meta: unknown, node: React.ReactNode) {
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
		return root
	}
	const text = (name: string) => container.querySelector(`[data-${name}]`)?.textContent

	it('hands plugins the root meta, the running extensions and the composer options', async () => {
		const root = await render(
			{ site: { name: 'Pluxum' }, extensions: ['forum-solved'], uiSlots: [] },
			<ComposerOptionsProvider>
				<Probe />
			</ComposerOptionsProvider>,
		)
		expect(text('site')).toBe('Pluxum')
		expect(text('solved')).toBe('true')
		expect(text('tags')).toBe('false')
		expect(text('provider')).toBe('true')
		await act(async () => root.unmount())
	})

	it('reads null meta and detached options when there is none', async () => {
		const root = await render(null, <Probe />)
		expect(text('site')).toBe('none')
		expect(text('solved')).toBe('false')
		expect(text('provider')).toBe('false')
		await act(async () => root.unmount())
	})
})
