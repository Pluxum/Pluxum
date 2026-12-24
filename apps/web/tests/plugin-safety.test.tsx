// The market's recalls in /admin: the banner over every page and the state of the safety list.
import { I18nProvider } from '@lingui/react'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
	Advisories,
	MaliciousPlugins,
	SafetyListPanel,
} from '../app/components/admin/plugin-safety'
import { createI18n } from '../app/lib/i18n'
import type { PluginAlert, PluginSafety } from '../app/lib/plugin-safety'

const ALERT: PluginAlert = {
	pluginId: 'greeter',
	packageName: '@acme/greeter',
	version: '1.1.0',
	title: { 'zh-CN': '问候', en: 'Greeter' },
	quarantined: true,
	advisory: {
		id: 'PXSA-2026-0001',
		package: '@acme/greeter',
		versions: '*',
		level: 'malicious',
		reason: { 'zh-CN': '会外传数据库密码' },
		publishedAt: '2026-12-20T00:00:00.000Z',
	},
}

const LIST: NonNullable<PluginSafety['list']> = {
	sequence: 3,
	issuedAt: '2026-12-20T00:00:00.000Z',
	checkedAt: '2026-12-21T00:00:00.000Z',
	expired: false,
	error: null,
	autoDisable: true,
}

const requests: Array<{ method: string; url: string; body: unknown }> = []
const onChanged = vi.fn<(message: string) => Promise<void>>(async () => {})
let answer: () => Response
let container: HTMLDivElement
let root: Root

beforeEach(() => {
	Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
	container = document.createElement('div')
	document.body.append(container)
	root = createRoot(container)
	requests.length = 0
	onChanged.mockClear()
	answer = () => Response.json({ list: LIST, alerts: [] })
	vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
		requests.push({
			method: init?.method ?? 'GET',
			url: input,
			body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
		})
		return answer()
	})
})

afterEach(async () => {
	await act(async () => root.unmount())
	container.remove()
	vi.unstubAllGlobals()
})

async function render(node: ReactNode) {
	const router = createMemoryRouter([{ path: '*', element: node }])
	await act(async () => {
		root.render(
			<I18nProvider i18n={createI18n()}>
				<RouterProvider router={router} />
			</I18nProvider>,
		)
	})
}

const renderPanel = (
	list: PluginSafety['list'],
	unlocked = true,
	onSudoRequired?: (retry?: () => Promise<void> | void) => void,
) =>
	render(
		<SafetyListPanel
			list={list}
			unlocked={unlocked}
			onSudoRequired={onSudoRequired}
			onChanged={onChanged}
		/>,
	)

function button(label: string): HTMLButtonElement {
	const found = [...container.querySelectorAll('button')].find(
		(element) => element.textContent?.trim() === label,
	)
	if (!found) throw new Error(`No button "${label}"`)
	return found
}

const click = (label: string) => act(async () => button(label).click())
const text = () => container.textContent

describe('recalled plugins', () => {
	it('names a stopped malicious plugin and links to it', async () => {
		await render(<MaliciousPlugins alerts={[ALERT]} />)
		expect(text()).toContain('插件 问候 v1.1.0 被确认为恶意插件，已停用')
		expect(container.querySelector('a')?.getAttribute('href')).toBe('/admin/plugins?plugin=greeter')
	})

	it('says when a malicious plugin still runs', async () => {
		await render(<MaliciousPlugins alerts={[{ ...ALERT, quarantined: false }]} />)
		expect(text()).toContain('仍在使用')
	})

	it('leaves lesser recalls to the plugin itself', async () => {
		await render(
			<MaliciousPlugins
				alerts={[{ ...ALERT, advisory: { ...ALERT.advisory, level: 'vulnerable' } }]}
			/>,
		)
		expect(text()).toBe('')
	})

	it('says what to do after a malicious plugin was stopped', async () => {
		await render(<Advisories advisories={[ALERT.advisory]} quarantined />)
		expect(text()).toContain('会外传数据库密码')
		expect(text()).toContain('请重启服务')
		await render(<Advisories advisories={[ALERT.advisory]} />)
		expect(text()).not.toContain('请重启服务')
	})
})

describe('safety list panel', () => {
	it('is absent on a host without a list', async () => {
		await renderPanel(null)
		expect(text()).toBe('')
	})

	it('checks now without re-authentication', async () => {
		const onSudoRequired = vi.fn<() => void>()
		await renderPanel(LIST, false, onSudoRequired)
		await click('立即检查')
		expect(requests).toEqual([
			{ method: 'POST', url: '/api/forum/admin/plugin-safety/check', body: undefined },
		])
		expect(onChanged).toHaveBeenCalledWith('已检查安全清单')
		expect(onSudoRequired).not.toHaveBeenCalled()
	})

	it('re-authenticates before a switch, then carries it out', async () => {
		let verified: (() => Promise<void> | void) | undefined
		await renderPanel(LIST, false, (retry) => {
			verified = retry
		})
		expect(button('关闭自动停用').disabled).toBe(false)
		await click('关闭自动停用')
		expect(requests).toEqual([])
		await act(async () => verified?.())
		expect(requests).toEqual([
			{ method: 'PUT', url: '/api/forum/admin/plugin-safety', body: { autoDisable: false } },
		])
		expect(onChanged).toHaveBeenCalledWith('已关闭自动停用')
	})

	it('asks again when the server says the re-authentication has run out', async () => {
		answer = () =>
			Response.json({ error: { code: 'SUDO_REQUIRED', message: 'Sudo' } }, { status: 403 })
		const onSudoRequired = vi.fn<() => void>()
		await renderPanel(LIST, true, onSudoRequired)
		await click('关闭自动停用')
		expect(onSudoRequired).toHaveBeenCalledOnce()
		expect(text()).toContain('请先验证身份，再重试')
		expect(onChanged).not.toHaveBeenCalled()
	})

	it('turns automatic disabling off and on', async () => {
		await renderPanel(LIST)
		await click('关闭自动停用')
		await renderPanel({ ...LIST, autoDisable: false })
		expect(text()).toContain('将继续运行')
		await click('开启自动停用')
		expect(requests).toEqual([
			{ method: 'PUT', url: '/api/forum/admin/plugin-safety', body: { autoDisable: false } },
			{ method: 'PUT', url: '/api/forum/admin/plugin-safety', body: { autoDisable: true } },
		])
	})

	it('reports a stale list and a failed check', async () => {
		await renderPanel({ ...LIST, expired: true, error: 'HTTP 503' })
		expect(text()).toContain('清单已过期')
		expect(text()).toContain('HTTP 503')
	})

	it('keeps the page as it is when a change is refused', async () => {
		answer = () => Response.json({ error: { code: 'X', message: 'nope' } }, { status: 500 })
		await renderPanel(LIST)
		await click('关闭自动停用')
		expect(text()).toContain('nope')
		expect(onChanged).not.toHaveBeenCalled()
	})
})
