// @vitest-environment happy-dom
import { act, useContext, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { i18n } from '@lingui/core'
import { describe, expect, it } from 'vitest'
import {
	FoldListButton,
	useExtensionRunning,
	ThreadList,
	useOpenThreadRef,
	useThreadHref,
	WebHostContext,
	WebHostProvider,
	type WebHostBridge,
} from '../src/web'

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)

function Probe() {
	const href = useThreadHref()
	return (
		<div data-probe>
			<span data-href>{href('1001-a')}</span>
			<span data-floor>{href('1001-a', 3)}</span>
			<span data-open>{String(useOpenThreadRef())}</span>
			<span data-running>{String(useExtensionRunning('forum-solved'))}</span>
			<ThreadList items={[]} hrefOf={() => ''} />
			<FoldListButton />
		</div>
	)
}

function mount(node: React.ReactNode) {
	const container = document.createElement('div')
	document.body.append(container)
	const root = createRoot(container)
	act(() => root.render(node))
	return {
		container,
		unmount() {
			act(() => root.unmount())
			container.remove()
		},
	}
}

function Grab(props: { onBridge: (bridge: WebHostBridge) => void }) {
	const current = useContext(WebHostContext)
	useEffect(() => props.onBridge(current), [current, props])
	return null
}

describe('@pluxum/sdk/web list bridge', () => {
	it('falls back to plain thread links and draws nothing outside a host', () => {
		const view = mount(<Probe />)
		expect(view.container.querySelector('[data-href]')?.textContent).toBe('/t/1001-a')
		expect(view.container.querySelector('[data-floor]')?.textContent).toBe('/t/1001-a/3')
		expect(view.container.querySelector('[data-open]')?.textContent).toBe('undefined')
		expect(view.container.querySelector('[data-running]')?.textContent).toBe('false')
		view.unmount()
	})

	it('hands the host the plugin props and its hooks', () => {
		const bridge: WebHostBridge = {
			useViewer: () => null,
			useExtensionRunning: (extId) => extId === 'forum-solved',
			useThread: () => null,
			useExtAction: () => {
				throw new Error('unused')
			},
			useIsTargetPost: () => false,
			usePostHotkey: () => undefined,
			ThreadList: (props) => <ul data-list={props.items.length} data-class={props.className} />,
			useThreadHref: () => (ref) => `/tags/a/t/${ref}?order=new`,
			useOpenThreadRef: () => '7',
			FoldListButton: () => <button data-fold type="button" />,
			loadEditorHost: () => Promise.resolve({ createSuggestionExtension: () => () => [] }),
		}
		const view = mount(
			<WebHostProvider bridge={bridge}>
				<Probe />
			</WebHostProvider>,
		)
		expect(view.container.querySelector('[data-href]')?.textContent).toBe(
			'/tags/a/t/1001-a?order=new',
		)
		expect(view.container.querySelector('[data-open]')?.textContent).toBe('7')
		expect(view.container.querySelector('[data-running]')?.textContent).toBe('true')
		expect(view.container.querySelector('[data-list="0"]')).not.toBeNull()
		expect(view.container.querySelector('[data-fold]')).not.toBeNull()
		view.unmount()
	})

	it('lends the editor no pieces outside a host', async () => {
		let bridge: WebHostBridge | undefined
		const view = mount(
			<Grab
				onBridge={(current) => {
					bridge = current
				}}
			/>,
		)
		const editor = await bridge?.loadEditorHost()
		const popup = editor?.createSuggestionExtension({
			name: 'probe',
			char: '@',
			disallowBefore: /x$/u,
			ariaLabel: () => 'probe',
			items: () => Promise.resolve([]),
			renderItem: () => ({ primary: '', secondary: '' }),
			linkFor: () => ({ text: '', href: '/' }),
		})
		expect(popup?.(i18n)).toEqual([])
		view.unmount()
	})
})
