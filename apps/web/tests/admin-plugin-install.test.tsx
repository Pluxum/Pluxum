// Installing plugins in /admin: the review page an admin decides on, and the kept versions of an
// installed plugin.
import { I18nProvider } from '@lingui/react'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InstalledVersions } from '../app/components/admin/installed-versions'
import { createI18n } from '../app/lib/i18n'
import {
	describeInstallFailure,
	formatBytes,
	localizedTitle,
	markDestructiveLines,
	type PluginReview,
} from '../app/lib/plugin-install'
import { AdminPluginInstallView } from '../app/routes/admin-plugin-install'
import { matchedIds } from './fixtures/page-harness'

const REVIEW: PluginReview = {
	reviewId: 'r1',
	reviewDigest: 'digest-1',
	expiresAt: '2026-12-21T13:00:00.000Z',
	id: 'greeter',
	packageName: '@acme/greeter',
	version: '1.1.0',
	installedVersion: null,
	title: { 'zh-CN': '问候', en: 'Greeter' },
	engine: '^1.0.0',
	integrity: 'sha512-x',
	publisher: 'alice',
	publishedAt: '2026-12-01T00:00:00.000Z',
	marketReviewed: false,
	originChanges: [],
	advisories: [],
	cooldownBlocked: false,
	cooldownMs: 86_400_000,
	fileCount: 3,
	hasBrowserCode: false,
	totalBytes: 2048,
	capabilities: { database: true, network: ['api.example.com'] },
	inject: ['forum'],
	optional: [],
	provides: null,
	dependencies: {},
	hasDestructiveSql: false,
	migrations: [],
}

const requests: Array<{ method: string; url: string; body: unknown }> = []
let answer: (url: string) => Response
let container: HTMLDivElement
let root: Root

beforeEach(() => {
	Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
	container = document.createElement('div')
	document.body.append(container)
	root = createRoot(container)
	requests.length = 0
	answer = () => Response.json({ ok: true })
	vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
		requests.push({
			method: init?.method ?? 'GET',
			url: input,
			body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
		})
		return answer(input)
	})
})

afterEach(async () => {
	await act(async () => root.unmount())
	container.remove()
	vi.unstubAllGlobals()
})

function Address() {
	const { pathname, search } = useLocation()
	return <output>{pathname + search}</output>
}

async function render(node: ReactNode) {
	const router = createMemoryRouter([
		{
			path: '*',
			element: (
				<>
					{node}
					<Address />
				</>
			),
		},
	])
	await act(async () => {
		root.render(
			<I18nProvider i18n={createI18n()}>
				<RouterProvider router={router} />
			</I18nProvider>,
		)
	})
}

const renderReview = (review: Partial<PluginReview>, active = true) =>
	render(
		<AdminPluginInstallView
			sudo={{ active, remainingMs: 60_000, methods: ['password'] }}
			sudoCallback={null}
			packageName=""
			review={{ ...REVIEW, ...review }}
			pageConflicts={[]}
			reviewExpired={false}
		/>,
	)

function button(label: string): HTMLButtonElement {
	const found = [...document.querySelectorAll('button')].filter(
		(element) => element.textContent?.trim() === label,
	)
	const last = found.at(-1)
	if (!last) throw new Error(`No button "${label}"`)
	return last
}

const click = (element: HTMLElement) => act(async () => element.click())
const address = () => container.querySelector('output')?.textContent

describe('install review page', () => {
	it('has its own route below the plugins page', () => {
		expect(matchedIds('/admin/plugins/install')).toContain('routes/admin-plugin-install')
	})

	it('downloads a package and opens its review', async () => {
		answer = () => Response.json(REVIEW, { status: 201 })
		await render(
			<AdminPluginInstallView
				sudo={{ active: false, remainingMs: 0 }}
				sudoCallback={null}
				packageName="@acme/greeter"
				review={null}
				pageConflicts={[]}
				reviewExpired
			/>,
		)
		expect(container.textContent).toContain('审阅已过期')
		expect(container.querySelector('a[href="/admin/market"]')).toBeNull()
		await click(button('下载并审阅'))
		expect(requests).toEqual([
			{
				method: 'POST',
				url: '/api/forum/admin/plugin-reviews',
				body: { name: '@acme/greeter' },
			},
		])
		expect(address()).toBe('/admin/plugins/install?review=r1&name=%40acme%2Fgreeter')
	})

	it('fetches an expired review again for the same release and market plugin', async () => {
		answer = () => Response.json(REVIEW, { status: 201 })
		await render(
			<AdminPluginInstallView
				sudo={{ active: false, remainingMs: 0 }}
				sudoCallback={null}
				packageName="@acme/greeter"
				version="1.1.0"
				review={null}
				pageConflicts={[]}
				reviewExpired
				hasMarket
				marketId="greeter"
			/>,
		)
		expect(container.textContent).toContain('返回模块详情')
		expect(container.querySelector('a[href="/admin/market"]')?.textContent).toBe('模块目录')
		await click(button('下载并审阅'))
		expect(requests[0]?.body).toEqual({ name: '@acme/greeter', version: '1.1.0' })
		expect(address()).toBe(
			'/admin/plugins/install?review=r1&name=%40acme%2Fgreeter&version=1.1.0&market=greeter',
		)
	})

	it('warns about missing provenance and installs once confirmed', async () => {
		answer = () => Response.json({ ok: true, pluginId: 'greeter', version: '1.1.0' })
		await renderReview({})
		expect(container.textContent).toContain('没有来源证明')
		expect(container.textContent).toContain('api.example.com')
		expect(container.textContent).toContain('不改动数据库')
		await click(button('安装 v1.1.0'))
		expect(requests).toEqual([
			{
				method: 'POST',
				url: '/api/forum/admin/plugin-reviews/r1/confirm',
				body: {
					reviewDigest: 'digest-1',
					overrideCooldown: false,
					acknowledgeDestructiveSql: false,
					acknowledgeOriginChange: false,
				},
			},
		])
		expect(address()).toBe('/admin/plugins?plugin=greeter')
	})

	it('needs a consent for a fresh release and for SQL that can lose data', async () => {
		await renderReview({
			installedVersion: '1.0.0',
			cooldownBlocked: true,
			hasDestructiveSql: true,
			provenance: { verified: true, subject: 'https://github.com/acme/greeter' },
			migrations: [
				{ filename: '0001_a.sql', sql: 'SELECT 1;', destructiveFindings: [], applied: true },
				{
					filename: '0002_b.sql',
					sql: 'SELECT 1;\nDROP TABLE\n  notes;\nSELECT 2;',
					destructiveFindings: [{ kind: 'drop-table', line: 2, endLine: 3 }],
					applied: false,
				},
			],
		})
		expect(container.textContent).toContain('来源证明有效')
		expect(container.textContent).toContain('v1.0.0 → v1.1.0')
		expect(
			[...container.querySelectorAll('[data-destructive]')].map((line) => line.textContent),
		).toEqual(['DROP TABLE', '  notes;'])
		// the technical details, then the applied and the pending migration
		expect([...container.querySelectorAll('details')].map((entry) => entry.open)).toEqual([
			false,
			false,
			true,
		])

		const [cooldown, sql] = container.querySelectorAll<HTMLInputElement>('input[type=checkbox]')
		expect(button('升级到 v1.1.0').disabled).toBe(true)
		await click(cooldown)
		expect(button('升级到 v1.1.0').disabled).toBe(true)
		await click(sql)
		expect(button('升级到 v1.1.0').disabled).toBe(false)
		await click(button('升级到 v1.1.0'))
		expect(requests[0]?.body).toMatchObject({
			overrideCooldown: true,
			acknowledgeDestructiveSql: true,
		})
	})

	it('needs a consent for an upgrade that comes from somewhere else', async () => {
		await renderReview({
			installedVersion: '1.0.0',
			originChanges: [
				{ kind: 'provenance-lost', previous: 'https://github.com/acme/greeter', current: null },
				{ kind: 'publisher-changed', previous: 'alice', current: 'mallory' },
			],
		})
		expect(container.textContent).toContain('来源和已安装的版本不同')
		expect(container.textContent).toContain('npm 发布账号从 alice 变成了 mallory')
		expect(button('升级到 v1.1.0').disabled).toBe(true)
		await click(container.querySelector<HTMLInputElement>('input[type=checkbox]')!)
		await click(button('升级到 v1.1.0'))
		expect(requests[0]?.body).toMatchObject({ acknowledgeOriginChange: true })
	})

	it('says when a repository kept its address but not its owner', async () => {
		const url = 'https://github.com/acme/greeter'
		await renderReview({
			installedVersion: '1.0.0',
			originChanges: [{ kind: 'repository-changed', previous: url, current: url }],
		})
		expect(container.textContent).toContain('已经不是原来那个仓库或主人')
	})

	it('shows what the market says and never installs a recalled version', async () => {
		const advisory = {
			id: 'PXSA-2026-0001',
			package: '@acme/greeter',
			versions: '<1.2.0',
			reason: { 'zh-CN': '可以读到私信', en: 'Reads private messages' },
			fixedIn: '1.2.0',
			publishedAt: '2026-12-20T00:00:00.000Z',
		}
		await renderReview({
			marketReviewed: true,
			advisories: [{ ...advisory, level: 'vulnerable' }],
		})
		expect(container.textContent).toContain('已审核')
		expect(container.textContent).toContain('可以读到私信')
		expect(container.textContent).toContain('v1.2.0 已修复')
		expect(button('安装 v1.1.0').disabled).toBe(false)

		await renderReview({ advisories: [{ ...advisory, level: 'blocked' }] })
		expect(button('安装 v1.1.0').disabled).toBe(true)
	})

	it('re-authenticates from the install button, then installs', async () => {
		answer = () => Response.json({ ok: true, pluginId: 'greeter', active: true })
		await renderReview({}, false)
		expect(button('安装 v1.1.0').disabled).toBe(false)
		await click(button('安装 v1.1.0'))
		expect(requests).toEqual([])

		const password = document.querySelector<HTMLInputElement>('input[type=password]')!
		await act(async () => {
			Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
				password,
				'secret',
			)
			password.dispatchEvent(new Event('input', { bubbles: true }))
		})
		await click(button('确认验证'))
		expect(requests.map(({ url }) => url)).toEqual([
			'/api/forum/admin/sudo',
			'/api/forum/admin/plugin-reviews/r1/confirm',
		])
		expect(address()).toBe('/admin/plugins?plugin=greeter')
	})

	it('returns to the review page unlocked after OIDC sudo re-authentication', async () => {
		const reviewUrl =
			'/admin/plugins/install?review=r1&name=%40acme%2Fgreeter&version=1.1.0&market=greeter'
		window.history.replaceState(null, '', reviewUrl)
		answer = () => Response.json({ url: 'https://idp.example/authorize?state=s1' })
		await render(
			<AdminPluginInstallView
				sudo={{ active: false, remainingMs: 0, methods: ['oidc'], oidcLabel: 'SSO' }}
				sudoCallback={null}
				packageName="@acme/greeter"
				version="1.1.0"
				review={REVIEW}
				pageConflicts={[]}
				reviewExpired={false}
			/>,
		)
		await click(button('通过 SSO 验证'))
		expect(requests).toEqual([
			{
				method: 'POST',
				url: '/api/forum/admin/sudo/oidc',
				body: { returnTo: reviewUrl },
			},
		])

		// After the OIDC provider redirects back with `?sudo=ok`, the review page stays intact,
		// strips `sudo=ok` from the address bar, and unlocks installation.
		window.history.replaceState(null, '', `${reviewUrl}&sudo=ok`)
		await render(
			<AdminPluginInstallView
				sudo={{
					active: true,
					remainingMs: 600_000,
					method: 'oidc',
					methods: ['oidc'],
					oidcLabel: 'SSO',
				}}
				sudoCallback="ok"
				packageName="@acme/greeter"
				version="1.1.0"
				review={REVIEW}
				pageConflicts={[]}
				reviewExpired={false}
			/>,
		)
		expect(container.textContent).toContain('已解锁敏感操作')
		expect(window.location.pathname + window.location.search).toBe(reviewUrl)
		expect(button('安装 v1.1.0').disabled).toBe(false)
	})

	it('keeps to short notes about what a release brings', async () => {
		await renderReview({
			hasBrowserCode: true,
			dependencies: { zod: '^4.0.0' },
			migrations: [
				{ filename: '0001_a.sql', sql: 'SELECT 1;', destructiveFindings: [], applied: false },
			],
		})
		expect(container.textContent).toContain('含前端代码')
		expect(container.textContent).toContain('作者声明，仅供参考')
		expect(container.textContent).toContain('未自动安装的依赖： zod@^4.0.0')
		expect(container.textContent).toContain('待执行 1 个迁移（不可撤销）')
	})

	it('says why an install failed and does not offer the spent review again', async () => {
		answer = () =>
			Response.json(
				{ error: { code: 'ACTIVATION_FAILED', message: 'boom at setup' } },
				{ status: 422 },
			)
		await renderReview({})
		await click(button('安装 v1.1.0'))
		expect(container.textContent).toContain('模块启动失败，已恢复原来的模块: boom at setup')
		expect(button('安装 v1.1.0').disabled).toBe(true)
		answer = () => Response.json({ ok: true })
		await click(button('重新获取'))
		expect(requests.at(-1)).toMatchObject({
			method: 'DELETE',
			url: '/api/forum/admin/plugin-reviews/r1',
		})
		expect(address()).toBe('/admin/plugins/install?name=%40acme%2Fgreeter')
	})
})

describe('installed versions', () => {
	const onChanged = vi.fn<(message: string, uninstalled: boolean) => Promise<void>>(async () => {})
	const onSudoRequired = vi.fn<() => void>()

	beforeEach(async () => {
		onChanged.mockClear()
		onSudoRequired.mockClear()
		await render(
			<InstalledVersions
				pluginId="greeter"
				installed={{
					packageName: '@acme/greeter',
					versions: [
						{ version: '1.1.0', installedAt: '2026-12-02T00:00:00.000Z', active: true },
						{ version: '1.0.0', installedAt: '2026-12-01T00:00:00.000Z', active: false },
					],
					advisories: [],
					quarantined: false,
				}}
				onChanged={onChanged}
				onSudoRequired={onSudoRequired}
			/>,
		)
	})

	it('switches to a kept version after saying the database stays', async () => {
		await click(button('切换到此版本'))
		expect(document.body.textContent).toContain('已执行的数据库迁移不会撤销')
		await click(button('切换'))
		expect(requests).toEqual([
			{
				method: 'POST',
				url: '/api/forum/admin/plugins/greeter/rollback',
				body: { version: '1.0.0' },
			},
		])
		expect(onChanged).toHaveBeenCalledWith('已切换到 v1.0.0', false)
	})

	it('uninstalls, and reports a missing re-authentication', async () => {
		answer = () =>
			Response.json({ error: { code: 'SUDO_REQUIRED', message: 'Sudo' } }, { status: 403 })
		await click(button('卸载'))
		expect(document.body.textContent).toContain('数据表、配置和密钥保留')
		await click(button('卸载'))
		expect(onSudoRequired).toHaveBeenCalledOnce()
		expect(document.body.textContent).toContain('请先验证身份，再重试')
		expect(onChanged).not.toHaveBeenCalled()

		answer = () => Response.json({ ok: true })
		await click(button('卸载'))
		expect(requests.at(-1)).toMatchObject({
			method: 'DELETE',
			url: '/api/forum/admin/plugins/greeter',
		})
		expect(onChanged).toHaveBeenCalledWith('模块 greeter 已卸载', true)
	})
})

describe('plugin-install helpers', () => {
	it('picks titles, sizes, and messages for the reader', () => {
		const title = { en: 'Greeter', 'zh-CN': '问候' }
		expect(localizedTitle(title, 'zh-CN')).toBe('问候')
		expect(localizedTitle(title, 'fr')).toBe('Greeter')
		expect(localizedTitle(undefined, 'en')).toBeUndefined()
		expect(formatBytes(2048, 'en')).toBe('2 KiB')
		expect(formatBytes(1_600_000, 'en')).toBe('1.5 MiB')
		const failure = { code: 'SOMETHING_NEW', message: 'raw', sudoRequired: false }
		expect(describeInstallFailure(failure, createI18n())).toBe('raw')
		expect(
			markDestructiveLines({
				filename: 'a.sql',
				sql: 'a\nb',
				destructiveFindings: [{ kind: 'delete', line: 2, endLine: 2 }],
				applied: false,
			}).map((line) => line.destructive),
		).toEqual([false, true])
	})
})
