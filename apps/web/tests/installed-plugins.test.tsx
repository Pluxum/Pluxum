// Frontends of plugins installed on a running site: how the browser loads them, who owns an
// extension ID, their messages, and what a throw on the server leaves of the page.
import type { UserProfileDto } from '@pluxum/domain'
import type { PluxumRuntime, PluginWebFrontend } from '@pluxum/runtime'
import type { ReplaceableComponentProps } from '@pluxum/sdk/web'
import type { ReactNode } from 'react'
import { renderToString } from 'react-dom/server'
import { createStaticHandler, createStaticRouter, StaticRouterProvider } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { loadMessages } from '../app/lib/i18n.server'
import { loadInstalledWebPlugins } from '../app/lib/installed-plugins'
import {
	installedPluginAssets,
	setInstalledPluginMessages,
} from '../app/lib/installed-plugins.server'
import { Replaceable } from '../app/lib/replaceable'
import {
	registerWebPlugin,
	setInstalledWebPlugins,
	webPluginSpec,
	webPluginSpecs,
} from '../app/lib/web-plugins'
import { ProfileSlots } from '../app/slots/slots'

function runtimeWith(frontends: ReadonlyArray<Partial<PluginWebFrontend['bundle']>>) {
	const list = frontends.map((bundle, index) => ({ id: `p${index}`, bundle }))
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the only method these functions call
	return { listWebFrontends: () => list } as unknown as PluxumRuntime
}

async function renderOnServer(meta: object, node: () => ReactNode): Promise<string> {
	const routes = [{ id: 'root', path: '/', loader: () => ({ meta }), Component: node }]
	const handler = createStaticHandler(routes)
	const context = await handler.query(new Request('http://localhost/'))
	if (context instanceof Response) throw new Error('Unexpected response')
	return renderToString(
		<StaticRouterProvider
			router={createStaticRouter(handler.dataRoutes, context)}
			context={context}
			hydrate={false}
		/>,
	)
}

afterEach(() => {
	document.head.innerHTML = ''
	setInstalledWebPlugins(() => [])
	setInstalledPluginMessages(runtimeWith([]))
	vi.restoreAllMocks()
})

describe('installed plugin frontends', () => {
	it('loads the modules the page names and goes on without a broken one', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
		for (const [id, source] of [
			['good', 'export const webPlugins = { good: { slots: {} } }'],
			['bad', 'throw new Error("no")'],
		] as const) {
			const link = document.createElement('link')
			link.rel = 'modulepreload'
			link.dataset.pluxumPlugin = id
			link.href = `data:text/javascript,${encodeURIComponent(source)}`
			document.head.append(link)
		}
		await loadInstalledWebPlugins()
		expect(webPluginSpec('good')).toEqual({ slots: {} })
		expect(webPluginSpec('bad')).toBeUndefined()
		expect(log).toHaveBeenCalledWith(expect.stringContaining('"bad"'), expect.anything())
	})

	it('never lets an installed plugin take over a built-in extension', () => {
		const builtIn = { slots: {} }
		registerWebPlugin('fixture-built-in', builtIn)
		const own = { slots: {} }
		setInstalledWebPlugins(() => [{ webPlugins: { 'fixture-built-in': {}, own } }, null])
		expect(webPluginSpec('fixture-built-in')).toBe(builtIn)
		expect(webPluginSpecs().get('fixture-built-in')).toBe(builtIn)
		expect(webPluginSpecs().get('own')).toBe(own)
		expect(webPluginSpec('toString')).toBeUndefined()
	})

	it('names what a page loads, and nothing without installed frontends', () => {
		expect(installedPluginAssets(runtimeWith([]))).toBeNull()
		expect(
			installedPluginAssets(
				runtimeWith([
					{ mountId: 'p0-aa', dir: '/x', hasStyle: true },
					{ mountId: 'p1-bb', dir: '/y', hasStyle: false },
				]),
			),
		).toMatchObject({
			scripts: [{ id: 'p0' }, { id: 'p1' }],
			styles: ['/plugin-assets/p0-aa/style.css'],
		})
	})

	it('adds plugin messages without changing the forum’s own', async () => {
		const own = await loadMessages('en')
		const [id = ''] = Object.keys(own)
		setInstalledPluginMessages(
			runtimeWith([
				{ messages: { en: { 'p.hi': 'Hi', 'p.greet': 'Hello {name}!', [id]: 'hijacked' } } },
			]),
		)
		const merged = await loadMessages('en')
		expect(merged['p.hi']).toEqual(['Hi'])
		expect(merged['p.greet']).toEqual(['Hello ', ['name'], '!'])
		expect(merged[id]).toEqual(own[id])
	})

	it('renders the built-in on the server when a replacement throws there', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => undefined)
		const Avatar = Replaceable('Avatar', () => <i>built-in</i>)
		setInstalledWebPlugins(() => [
			{
				webPlugins: {
					thrower: {
						replace: {
							Avatar: () => {
								throw new Error('needs a browser')
							},
						},
					},
				},
			},
		])
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the fixture reads no props
		const props = {} as ReplaceableComponentProps['Avatar']
		const html = await renderOnServer({ extensions: ['thrower'] }, () => (
			<main>
				<Avatar {...props} />
			</main>
		))
		expect(html).toContain('<i>built-in</i>')
	})

	it('puts the profile section of an unknown extension under 「关于」 only', async () => {
		setInstalledWebPlugins(() => [
			{ webPlugins: { newcomer: { slots: { 'user.profile.tabs': () => <b>newcomer</b> } } } },
		])
		const meta = { uiSlots: [{ slot: 'user.profile.tabs', extId: 'newcomer' }] }
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the fixture reads no props
		const profile = {} as UserProfileDto
		const html = (section: 'about' | 'status' | 'settings') =>
			renderOnServer(meta, () => <ProfileSlots profile={profile} section={section} />)
		expect(await html('about')).toContain('newcomer')
		expect(await html('status')).not.toContain('newcomer')
		expect(await html('settings')).not.toContain('newcomer')
	})
})
