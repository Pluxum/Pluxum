// One module's page: its switch, what it asks before and after, and what it warns about.
import { I18nProvider } from '@lingui/react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider, useLoaderData } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AdminPluginRecord as Plugin } from '../app/lib/admin-p4'
import { createI18n } from '../app/lib/i18n'
import AdminPluginRoute from '../app/routes/admin-plugin'

type PageProps = Parameters<typeof AdminPluginRoute>[0]
type Data = PageProps['loaderData']

interface Call {
	readonly method: string
	readonly url: string
	readonly body: unknown
}

const calls: Call[] = []
let respond: (call: Call) => Response
let current: Data
let container: HTMLDivElement
let root: Root

beforeEach(() => {
	Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
	window.sessionStorage.clear()
	container = document.createElement('div')
	document.body.append(container)
	root = createRoot(container)
	calls.length = 0
	respond = () => Response.json({ ok: true })
	vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
		const call = {
			method: init?.method ?? 'GET',
			url,
			body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
		}
		calls.push(call)
		return respond(call)
	})
})

afterEach(async () => {
	await act(async () => root.unmount())
	container.remove()
	vi.unstubAllGlobals()
})

function Page() {
	const loaderData = useLoaderData<Data>()
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the page reads only `loaderData`
	return <AdminPluginRoute {...({ loaderData } as PageProps)} />
}

type Rest = Omit<Partial<Data>, 'plugins'> & { plugins?: readonly Plugin[] }

async function open(plugin: Plugin, rest: Rest = {}) {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the route's type turns `unknown` defaults into `undefined`
	current = {
		plugin,
		plugins: [plugin],
		safeMode: false,
		restartSuggested: false,
		boards: undefined,
		pageConflicts: {},
		sudo: { active: true, remainingMs: 60_000, methods: ['password'] },
		sudoCallback: null,
		...rest,
	} as Data
	const router = createMemoryRouter(
		[
			{
				path: '/admin/plugins/:pluginId',
				loader: () => current,
				HydrateFallback: () => null,
				Component: Page,
			},
		],
		{ initialEntries: [`/admin/plugins/${plugin.id}`] },
	)
	await act(async () => {
		root.render(
			<I18nProvider i18n={createI18n()}>
				<RouterProvider router={router} />
			</I18nProvider>,
		)
	})
}

const buttons = (label: string) =>
	[...document.querySelectorAll('button')].filter((button) => button.textContent?.trim() === label)

async function press(element: HTMLElement | undefined) {
	if (!element) throw new Error('nothing to press')
	await act(async () => element.click())
}

const moduleSwitch = () => container.querySelector<HTMLButtonElement>('button[role="switch"]')
const sent = () => calls.map((call) => `${call.method} ${call.url.replace('/api/forum', '')}`)

const mail: Plugin = {
	id: 'mail',
	status: 'stopped',
	enabled: false,
	configSchema: {
		type: 'object',
		properties: {
			enabled: { type: 'boolean', default: false, 'x-ui': { moduleSwitch: true } },
			host: { type: 'string', default: '' },
		},
	},
	configValue: { enabled: false, host: 'smtp.test' },
	configRevision: 3,
}

describe('the module switch', () => {
	it('turns the module’s own flag on first, then the module', async () => {
		await open(mail)
		expect(moduleSwitch()?.getAttribute('aria-checked')).toBe('false')
		// The flag has no field of its own: the switch stands for it.
		expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(0)
		await press(moduleSwitch() ?? undefined)
		expect(sent()).toEqual(['PUT /admin/plugins/mail/config', 'POST /admin/plugins/mail/enable'])
		expect(calls[0]?.body).toEqual({
			value: { enabled: true, host: 'smtp.test' },
			expectedRevision: 3,
		})
	})

	it('asks for the password, then retries against what has been loaded since', async () => {
		respond = (call) => {
			if (call.method !== 'PUT' || calls.length > 1) return Response.json({ ok: true })
			current = { ...current, plugin: { ...current.plugin, configRevision: 4 } }
			return Response.json({ error: { code: 'SUDO_REQUIRED', message: 'again' } }, { status: 403 })
		}
		await open(mail)
		await press(moduleSwitch() ?? undefined)
		const password = document.querySelector<HTMLInputElement>('input[type="password"]')
		if (!password) throw new Error('no password dialog')
		await act(async () => {
			Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
				password,
				'secret',
			)
			password.dispatchEvent(new Event('input', { bubbles: true }))
		})
		await press(buttons('确认验证')[0])
		expect(sent()).toEqual([
			'PUT /admin/plugins/mail/config',
			'POST /admin/sudo',
			'PUT /admin/plugins/mail/config',
			'POST /admin/plugins/mail/enable',
		])
		expect(calls[2]?.body).toMatchObject({ expectedRevision: 4 })
	})

	it('names what stops along with it before turning a module off', async () => {
		const tags: Plugin = { id: 'tags', status: 'running', enabled: true, dependents: ['search'] }
		const search: Plugin = { id: 'search', status: 'running', enabled: true }
		await open(tags, { plugins: [tags, search] })
		await press(moduleSwitch() ?? undefined)
		expect(document.body.textContent).toContain('同时停止：')
		expect(calls).toHaveLength(0)
		await press(buttons('关闭')[0])
		expect(sent()).toEqual(['POST /admin/plugins/tags/disable'])
	})

	it('says why a module refuses to be turned off', async () => {
		respond = () =>
			Response.json({ error: { code: 'sign_in_lockout', message: 'raw' } }, { status: 409 })
		await open({ id: 'accounts', status: 'running', enabled: true })
		await press(moduleSwitch() ?? undefined)
		expect(container.textContent).toContain('请先接入外部账号登录')
	})

	it('offers to start a module that is on but lacks a dependency', async () => {
		await open({ id: 'push', status: 'missing-deps', enabled: true, missing: ['cache'] })
		await press(buttons('启动')[0])
		expect(sent()).toEqual(['POST /admin/plugins/push/enable'])
	})
})

describe('what a module page warns about', () => {
	it('mentions a pending restart, safe mode and taken page addresses', async () => {
		await open(
			{ id: 'greeter', status: 'stopped', enabled: true, loaded: false, safeMode: true },
			{
				safeMode: true,
				restartSuggested: true,
				pageConflicts: { greeter: [{ path: '/search', extId: null }] },
			},
		)
		const text = container.textContent
		expect(text).toContain('存在需重启生效的变更')
		expect(text).toContain('安全模式下不加载已安装的模块')
		expect(text).toContain('这些页面地址已被占用')
		expect(text).toContain('/search （站点自带页面）')
		expect(moduleSwitch()?.disabled).toBe(true)
	})

	it('deletes the secrets a field wrote, nested ones too, and no others', async () => {
		await open({
			id: 'greeter',
			status: 'running',
			enabled: true,
			configSchema: {
				type: 'object',
				properties: {
					smtp: {
						type: 'object',
						properties: { password: { type: 'string', 'x-ui': { widget: 'password' } } },
					},
				},
			},
			secretKeys: ['smtp.password', 'signing-key'],
		})
		expect(buttons('删除密钥')).toHaveLength(1)
		expect(container.textContent).toContain('系统自动生成')
	})
})

const box = (name: string) => container.querySelector<HTMLElement>(`[role="switch"][id$="${name}"]`)
const on = (name: string) => box(name)?.getAttribute('aria-checked') === 'true'

describe('settings that name boards or depend on each other', () => {
	const boards = [
		{ id: 'c1', slug: 'talk', name: 'Talk', kind: 'board' },
		{ id: 'c2', slug: 'help', name: 'Help', kind: 'board' },
	]

	it('picks boards by name and stores their slugs the way the field holds them', async () => {
		await open(
			{
				id: 'modes',
				status: 'running',
				enabled: true,
				configSchema: {
					type: 'object',
					properties: { categories: { type: 'string', 'x-ui': { widget: 'boards' } } },
				},
				configValue: { categories: 'talk,gone' },
			},
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only slug and name are read
			{ boards: boards as unknown as Data['boards'] },
		)
		const labels = [...container.querySelectorAll('fieldset label')]
		expect(labels.map((label) => label.textContent)).toEqual(['Talk', 'Help', '/gone'])
		await press(labels[1]?.querySelector('input') ?? undefined)
		await press(buttons('保存配置')[0])
		expect(calls[0]?.body).toMatchObject({ value: { categories: 'talk,gone,help' } })
	})

	it('turns on what a switch requires, and off what requires it', async () => {
		const flag = { type: 'boolean', default: false } as const
		await open({
			id: 'agents',
			status: 'running',
			enabled: true,
			configSchema: {
				type: 'object',
				properties: {
					enableTokens: { ...flag, title: 'tokens' },
					enableBots: { ...flag, title: 'bots', 'x-ui': { requires: ['enableTokens'] } },
				},
			},
		})
		await press(box('enableBots') ?? undefined)
		expect([on('enableTokens'), on('enableBots')]).toEqual([true, true])
		await press(box('enableTokens') ?? undefined)
		expect([on('enableTokens'), on('enableBots')]).toEqual([false, false])
	})
})
