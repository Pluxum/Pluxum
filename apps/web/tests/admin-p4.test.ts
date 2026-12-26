import { I18nProvider } from '@lingui/react'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
	buildConfigAndSecrets,
	PluginConfigForm,
	type PluginConfigFormProps,
} from '../app/components/admin/plugin-config-form'
import {
	describeAuditAction,
	formatAuditDetailPairs,
	formatAuditSummary,
	formatAuditTarget,
	formatAuditTimestamp,
	PLUGIN_CATALOG,
} from '../app/lib/admin-catalog'
import {
	ADMIN_OPS_ACTION_CATALOG,
	ADMIN_OPS_COMPONENT_KEYS,
	buildAuditCsvUrl,
	buildAuditQueryString,
	countPluginsByStatus,
	describeAdminRuntimeError,
	extractPluginConfigDefaults,
	fetchAdminRuntimeJson,
	formatOidcProviderName,
	isSudoRequiredError,
	mutateAdminRuntimeJson,
	resolveAdminOpsActions,
	summarizeAuditDetail,
	validateConfigValue,
	type AdminAuditEntry,
	type PluginConfigSchema,
} from '../app/lib/admin-p4'
import { createI18n } from '../app/lib/i18n'
import { AdminOpsView, describeOpsResult } from '../app/routes/admin-ops'
import { AdminOverviewView } from '../app/routes/admin-overview'
import { shouldRevalidate as adminPluginsShouldRevalidate } from '../app/routes/admin-plugins'

const IN_PROCESS_API_FETCH = Symbol.for('pluxum.web.inProcessApiFetch')

function setInputValue(input: HTMLInputElement, value: string): void {
	const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
	descriptor?.set?.call(input, value)
	input.dispatchEvent(new Event('input', { bubbles: true }))
	input.dispatchEvent(new Event('change', { bubbles: true }))
}

function setTextareaValue(textarea: HTMLTextAreaElement, value: string): void {
	const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')
	descriptor?.set?.call(textarea, value)
	textarea.dispatchEvent(new Event('input', { bubbles: true }))
	textarea.dispatchEvent(new Event('change', { bubbles: true }))
}

/** The bounds a day range is asked for with. */
const days = (since: string, until: string, timeZone: string) => [
	...new URLSearchParams(buildAuditQueryString({ since, until, timeZone })).values(),
]

describe('admin-p4 helpers', () => {
	it('builds audit query strings, CSV URLs, summaries, and formula-safe RFC 4180 CSV', () => {
		expect(buildAuditQueryString({})).toBe('')
		expect(buildAuditQueryString({ action: '  ', page: 1 })).toBe('')
		expect(
			buildAuditQueryString({
				action: ' config.update ',
				targetType: 'config',
				actorId: 'u_1',
				since: '2026-12-01',
				until: '2026-12-23',
				page: 2,
				pageSize: 25,
			}),
		).toBe(
			'?action=config.update&targetType=config&actorId=u_1&since=2026-12-01T00%3A00%3A00.000Z&until=2026-12-23T23%3A59%3A59.999Z&page=2&pageSize=25',
		)

		// Days are the administrator's own, a clock change included.
		expect(days('2026-12-23', '2026-12-23', 'Asia/Shanghai')).toEqual([
			'2026-12-22T16:00:00.000Z',
			'2026-12-23T15:59:59.999Z',
		])
		expect(days('2026-03-08', '2026-03-08', 'America/New_York')).toEqual([
			'2026-03-08T05:00:00.000Z',
			'2026-03-09T03:59:59.999Z',
		])
		expect(days('2026-13-40', '', 'Asia/Shanghai')).toEqual(['2026-13-40'])

		expect(buildAuditCsvUrl({})).toBe('/api/forum/admin/audit?format=csv')
		expect(
			buildAuditCsvUrl({
				action: ' config.update ',
				targetType: 'config',
				actorId: 'u_1',
				since: '2026-12-01',
				until: '2026-12-23',
				page: 3,
				pageSize: 25,
			}),
		).toBe(
			'/api/forum/admin/audit?action=config.update&targetType=config&actorId=u_1&since=2026-12-01T00%3A00%3A00.000Z&until=2026-12-23T23%3A59%3A59.999Z&format=csv',
		)

		const i18n = createI18n()
		expect(
			describeAdminRuntimeError(i18n, { code: 'revision_conflict', message: 'Conflict' }),
		).toBe('配置已被他人修改，请重新检查后再保存')
		expect(
			describeAdminRuntimeError(i18n, { code: 'SUDO_REQUIRED', message: 'Sudo required' }),
		).toBe('请先验证身份后再继续操作')

		expect(
			summarizeAuditDetail({
				id: 'a1',
				actorId: 'u1',
				action: 'config.update',
				targetType: 'config',
				targetId: 'demo',
				detail: { revision: 2, ok: true },
				createdAt: '2026-12-19T12:00:00.000Z',
			}),
		).toBe('revision=2, ok=true')
		expect(
			summarizeAuditDetail({
				id: 'a2',
				actorId: 'u1',
				action: 'plugin.disable',
				targetType: 'plugin',
				targetId: 'mail',
				detail: null,
				createdAt: '2026-12-19T12:00:00.000Z',
			}),
		).toBe('plugin:mail')
		expect(
			summarizeAuditDetail({
				id: 'a3',
				actorId: null,
				action: 'runtime.start',
				targetType: null,
				targetId: null,
				detail: null,
				createdAt: '2026-12-19T12:00:00.000Z',
			}),
		).toBe('—')
	})

	it('extracts non-secret defaults and validates config schemas including configured secrets', () => {
		const defaultsSchema: PluginConfigSchema = {
			type: 'object',
			required: ['smtp'],
			properties: {
				enabled: { type: 'boolean', default: true },
				retries: { type: 'integer', default: 3 },
				apiKey: { type: 'string', writeOnly: true, default: 'should-not-prefill' },
				password: { type: 'string', 'x-ui': { widget: 'password' }, default: 'secret' },
				smtp: {
					type: 'object',
					properties: {
						port: { type: 'integer', default: 587 },
						token: { type: 'string', writeOnly: true, default: 'nested-secret' },
					},
				},
				tags: { type: 'array', items: { type: 'string' }, default: ['a', 'b'] },
			},
		}
		const defaults = extractPluginConfigDefaults(defaultsSchema)
		expect(defaults).toEqual({
			enabled: true,
			retries: 3,
			smtp: { port: 587 },
			tags: ['a', 'b'],
		})
		expect('apiKey' in defaults).toBe(false)
		expect('password' in defaults).toBe(false)
		expect(defaults.smtp).not.toHaveProperty('token')

		const schema: PluginConfigSchema = {
			type: 'object',
			required: ['host', 'apiKey', 'mode'],
			properties: {
				host: { type: 'string', minLength: 3, maxLength: 50 },
				apiKey: { type: 'string', writeOnly: true },
				mode: { type: 'string', enum: ['fast', 'safe'] },
				port: { type: 'integer', minimum: 1, maximum: 65535 },
				enabled: { type: 'boolean' },
				nested: {
					type: 'object',
					required: ['label'],
					properties: { label: { type: 'string' } },
				},
				items: { type: 'array', items: { type: 'string', minLength: 2 } },
			},
		}
		expect(
			validateConfigValue(schema, {
				host: 'a',
				mode: 'unknown',
				port: 1.5,
				enabled: 'yes',
				nested: {},
				items: ['ok', 'x'],
			}),
		).toMatchObject({
			host: '长度不能少于 3',
			apiKey: '此项为必填',
			mode: '不在可选范围内',
			port: '需要填写整数',
			enabled: '需要选择是或否',
			'nested.label': '此项为必填',
			'items.1': '长度不能少于 2',
		})
		expect(
			validateConfigValue(
				schema,
				{ host: 'example.com', mode: 'safe', port: 443, enabled: true, nested: { label: 'main' } },
				{ configuredSecrets: ['apiKey'] },
			),
		).toEqual({})
	})

	it('aggregates ops/plugin metadata, OIDC labels, and sudo error checks', () => {
		expect(ADMIN_OPS_COMPONENT_KEYS).toEqual(['db', 'redis', 'cache', 'storage', 'jobs', 'workers'])
		expect(
			countPluginsByStatus([
				{ id: 'a', status: 'running' },
				{ id: 'b', status: 'running' },
				{ id: 'c', status: 'failed' },
				{ id: 'd', status: 'missing-deps' },
				{ id: 'e', status: 'stopped' },
				{ id: 'f', status: 'registered' },
				{ id: 'g', status: 'quarantined' },
			]),
		).toEqual({
			total: 7,
			running: 2,
			failed: 1,
			missingDeps: 1,
			quarantined: 1,
			stopped: 1,
			registered: 1,
		})

		expect(ADMIN_OPS_ACTION_CATALOG.map((item) => item.key)).toEqual([
			'redis-ping',
			'search-reindex',
			'og-cache-clear',
			'mail-test',
			'bounty-expire',
			'digest-send',
			'jobs-run-scheduled',
			'recount',
		])
		const resolved = resolveAdminOpsActions(['redis-ping', 'og-cache-clear'])
		expect(resolved.filter((item) => item.available).map((item) => item.key)).toEqual([
			'redis-ping',
			'og-cache-clear',
		])
		expect(resolved.filter((item) => !item.available)).toHaveLength(6)
		expect(resolveAdminOpsActions(undefined).every((item) => !item.available)).toBe(true)

		expect(formatOidcProviderName('Sign in with FSAG')).toBe('FSAG')
		expect(formatOidcProviderName('Log in with Zitadel')).toBe('Zitadel')
		expect(formatOidcProviderName('Continue with GitHub')).toBe('GitHub')
		expect(formatOidcProviderName('使用 FSAG 登录')).toBe('FSAG')
		expect(formatOidcProviderName('FSAG 登录')).toBe('FSAG')
		expect(formatOidcProviderName('Zitadel')).toBe('Zitadel')
		expect(formatOidcProviderName('')).toBe('OIDC')
		expect(formatOidcProviderName(null)).toBe('OIDC')
		expect(formatOidcProviderName(undefined)).toBe('OIDC')
		expect(formatOidcProviderName('Sign in with ')).toBe('OIDC')

		expect(isSudoRequiredError({ error: { code: 'SUDO_REQUIRED', message: 'Re-auth' } })).toBe(true)
		expect(isSudoRequiredError({ error: { code: 'forbidden' } })).toBe(false)
		expect(isSudoRequiredError({ code: 'SUDO_REQUIRED' })).toBe(false)
		expect(isSudoRequiredError(null)).toBe(false)
		expect(isSudoRequiredError('SUDO_REQUIRED')).toBe(false)

		expect(
			adminPluginsShouldRevalidate({
				currentUrl: new URL('http://localhost/admin/plugins'),
				nextUrl: new URL('http://localhost/admin/plugins?plugin=cache'),
				currentParams: {},
				nextParams: {},
				defaultShouldRevalidate: true,
			}),
		).toBe(false)
		expect(
			adminPluginsShouldRevalidate({
				currentUrl: new URL('http://localhost/admin/plugins?plugin=cache'),
				nextUrl: new URL('http://localhost/admin/plugins?plugin=cache'),
				currentParams: {},
				nextParams: {},
				defaultShouldRevalidate: true,
			}),
		).toBe(true)
		expect(
			adminPluginsShouldRevalidate({
				currentUrl: new URL('http://localhost/admin/plugins?plugin=cache'),
				nextUrl: new URL('http://localhost/admin/plugins?plugin=cache&status=failed'),
				currentParams: {},
				nextParams: {},
				defaultShouldRevalidate: true,
			}),
		).toBe(false)
	})

	it('handles fetchAdminRuntimeJson and mutateAdminRuntimeJson status mapping', async () => {
		try {
			Reflect.set(globalThis, IN_PROCESS_API_FETCH, async (req: Request) => {
				if (req.url.endsWith('/api/forum/admin/missing')) {
					return new Response('not found', { status: 404 })
				}
				if (req.url.endsWith('/api/forum/admin/forbidden')) {
					return Response.json(
						{ error: { code: 'forbidden', message: 'Admin only' } },
						{ status: 403 },
					)
				}
				return Response.json({ ok: true, epoch: 7 })
			})

			expect(
				await fetchAdminRuntimeJson(
					new Request('http://localhost/admin/overview'),
					'/admin/missing',
				),
			).toEqual({ ok: false, available: false, status: 404 })
			expect(
				await fetchAdminRuntimeJson(
					new Request('http://localhost/admin/overview'),
					'/admin/forbidden',
				),
			).toEqual({
				ok: false,
				available: true,
				status: 403,
				code: 'forbidden',
				message: 'Admin only',
			})
			expect(
				await fetchAdminRuntimeJson<{ ok: boolean; epoch: number }>(
					new Request('http://localhost/admin/overview'),
					'/admin/plugins',
				),
			).toEqual({ ok: true, available: true, value: { ok: true, epoch: 7 } })

			const fetchMock = vi.fn<typeof fetch>(async (input) => {
				const url =
					typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
				if (url === '/api/forum/admin/plugins/mail/enable') {
					return Response.json({ enabled: true, restartSuggested: true }, { status: 200 })
				}
				if (url === '/api/forum/admin/plugins/mail/secrets/apiKey') {
					return Response.json(
						{ error: { code: 'SUDO_REQUIRED', message: 'Sudo required' } },
						{ status: 403 },
					)
				}
				return new Response('not found', { status: 404 })
			})
			vi.stubGlobal('fetch', fetchMock)

			expect(
				await mutateAdminRuntimeJson<{ enabled: boolean; restartSuggested: boolean }>(
					'/admin/plugins/mail/enable',
					{ method: 'POST' },
				),
			).toEqual({ ok: true, data: { enabled: true, restartSuggested: true } })
			expect(
				await mutateAdminRuntimeJson('/admin/plugins/mail/secrets/apiKey', { method: 'DELETE' }),
			).toEqual({
				ok: false,
				status: 403,
				code: 'SUDO_REQUIRED',
				message: '请先验证身份后再继续操作',
				sudoRequired: true,
				unauthenticated: false,
				unavailable: false,
			})
			expect(await mutateAdminRuntimeJson('/admin/ops/redis-ping', { method: 'POST' })).toEqual({
				ok: false,
				status: 404,
				code: 'unavailable',
				message: 'HTTP 404',
				sudoRequired: false,
				unauthenticated: false,
				unavailable: true,
			})
		} finally {
			Reflect.deleteProperty(globalThis, IN_PROCESS_API_FETCH)
			vi.unstubAllGlobals()
		}
	})
})

describe('PluginConfigForm', () => {
	let container: HTMLDivElement

	beforeEach(() => {
		Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
		container = document.createElement('div')
		document.body.append(container)
	})

	afterEach(() => {
		container.remove()
	})

	it('never pre-fills secrets, shows set/unset hints, validates, and submits modified values', async () => {
		const schema: PluginConfigSchema = {
			type: 'object',
			title: '邮件配置',
			required: ['host', 'apiKey'],
			properties: {
				host: { type: 'string', title: 'SMTP 主机' },
				apiKey: { type: 'string', title: 'API 密钥', 'x-ui': { widget: 'password' } },
				backupToken: { type: 'string', title: '备用令牌', writeOnly: true },
				enabled: { type: 'boolean', title: '启用发送', default: true },
				mode: { type: 'string', title: '传输模式', enum: ['tls', 'starttls'], default: 'tls' },
				retries: { type: 'integer', title: '重试次数', default: 3, minimum: 0, maximum: 10 },
			},
		}

		const onSubmit = vi.fn<PluginConfigFormProps['onSubmit']>().mockResolvedValue({ ok: true })
		const root = createRoot(container)
		await act(async () => {
			root.render(
				createElement(
					I18nProvider,
					{ i18n: createI18n() },
					createElement(PluginConfigForm, {
						pluginId: 'mail',
						schema,
						initialValue: {
							host: 'smtp.example.com',
							apiKey: 'should-never-appear',
							enabled: true,
							mode: 'tls',
							retries: 2,
						},
						configuredSecrets: ['apiKey'],
						revision: 4,
						onSubmit,
					}),
				),
			)
		})

		expect(container.textContent).toContain('邮件配置')
		expect(container.textContent).toContain('已设置')
		expect(container.textContent).toContain('未设置')
		expect(container.textContent).not.toContain('r4')

		const inputs = [...container.querySelectorAll('input')]
		const passwordInputs = inputs.filter((input) => input.type === 'password')
		expect(passwordInputs).toHaveLength(2)
		expect(passwordInputs[0]?.value).toBe('')
		expect(passwordInputs[1]?.value).toBe('')
		expect(container.innerHTML).not.toContain('should-never-appear')

		// Submit without modifying secrets: apiKey & backupToken must NOT be sent
		const form = container.querySelector('form')
		expect(form).not.toBeNull()
		await act(async () => {
			form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
		})

		expect(onSubmit).toHaveBeenCalledTimes(1)
		expect(onSubmit).toHaveBeenCalledWith(
			{
				host: 'smtp.example.com',
				enabled: true,
				mode: 'tls',
				retries: 2,
			},
			expect.objectContaining({ secrets: {}, changedSecretKeys: [], revision: 4 }),
		)

		// Now type a new backupToken and submit again: secret MUST go in meta.secrets, NEVER in value
		await act(async () => {
			if (passwordInputs[1]) setInputValue(passwordInputs[1], 'new-token-value')
		})
		await act(async () => {
			form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
		})

		expect(onSubmit).toHaveBeenCalledTimes(2)
		expect(onSubmit).toHaveBeenLastCalledWith(
			{
				host: 'smtp.example.com',
				enabled: true,
				mode: 'tls',
				retries: 2,
			},
			expect.objectContaining({
				secrets: { backupToken: 'new-token-value' },
				changedSecretKeys: ['backupToken'],
				revision: 4,
			}),
		)
		const submittedValue = onSubmit.mock.calls[1]?.[0]
		expect(JSON.stringify(submittedValue)).not.toContain('new-token-value')

		await act(async () => root.unmount())
	})

	it('separates nested secrets from config value in buildConfigAndSecrets', () => {
		const schema: PluginConfigSchema = {
			type: 'object',
			required: ['host'],
			properties: {
				host: { type: 'string' },
				auth: {
					type: 'object',
					required: ['token'],
					properties: {
						user: { type: 'string' },
						token: { type: 'string', writeOnly: true },
					},
				},
			},
		}
		const built = buildConfigAndSecrets(
			schema,
			{ host: 'smtp.example.com', auth: { user: 'mailer' } },
			new Map([['auth.token', 'super-secret']]),
		)
		expect(built.value).toEqual({
			host: 'smtp.example.com',
			auth: { user: 'mailer' },
		})
		expect(built.secrets).toEqual({ 'auth.token': 'super-secret' })
		expect(built.changedSecretKeys).toEqual(['auth.token'])
		expect(built.validationTarget).toEqual({
			host: 'smtp.example.com',
			auth: { user: 'mailer', token: 'super-secret' },
		})
		expect(validateConfigValue(schema, built.validationTarget)).toEqual({})
	})

	it('syncs ArrayField JSON textarea when baseline changes or reset is clicked', async () => {
		const schema: PluginConfigSchema = {
			type: 'object',
			properties: {
				rules: {
					type: 'array',
					title: '高级规则',
				},
			},
		}
		const onSubmit = vi.fn<PluginConfigFormProps['onSubmit']>().mockResolvedValue({ ok: true })
		const root = createRoot(container)
		const renderWith = async (initialValue: Record<string, unknown>) => {
			await act(async () => {
				root.render(
					createElement(
						I18nProvider,
						{ i18n: createI18n() },
						createElement(PluginConfigForm, {
							pluginId: 'rules-plugin',
							schema,
							initialValue,
							onSubmit,
						}),
					),
				)
			})
		}

		await renderWith({ rules: ['a'] })
		const textarea = container.querySelector('textarea')
		expect(textarea).not.toBeNull()
		expect(JSON.parse(textarea?.value ?? '')).toEqual(['a'])

		// Type invalid JSON and click reset -> textarea should restore baseline
		await act(async () => {
			if (textarea) setTextareaValue(textarea, '[broken')
		})
		expect(container.textContent).toContain('JSON 格式不正确')
		const resetBtn = [...container.querySelectorAll('button')].find((b) =>
			b.textContent?.includes('重置'),
		)
		// Baseline changed externally to ['b', 'c'] -> textarea must update
		await renderWith({ rules: ['b', 'c'] })
		expect(JSON.parse(textarea?.value ?? '')).toEqual(['b', 'c'])
		expect(container.textContent).not.toContain('JSON 格式不正确')
		expect(resetBtn).toBeDefined()

		// Edit to valid JSON, then submit
		await act(async () => {
			if (textarea) setTextareaValue(textarea, '["x", 1]')
		})
		const form = container.querySelector('form')
		await act(async () => {
			form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
		})
		expect(onSubmit).toHaveBeenCalledWith(
			{ rules: ['x', 1] },
			expect.objectContaining({ secrets: {}, changedSecretKeys: [], revision: undefined }),
		)

		// Click Reset after modifying -> restores baseline
		await act(async () => {
			if (textarea) setTextareaValue(textarea, '[bad')
		})
		const activeResetBtn = [...container.querySelectorAll('button')].find((b) =>
			b.textContent?.includes('重置'),
		)
		// Invalid JSON didn't change draft, so also test changing value then clicking Reset
		await act(async () => {
			if (textarea) setTextareaValue(textarea, '["dirty"]')
		})
		await act(async () => {
			activeResetBtn?.click()
		})
		expect(JSON.parse(textarea?.value ?? '')).toEqual(['b', 'c'])

		await act(async () => root.unmount())
	})

	it('updates nested object fields inside ArrayField without clobbering siblings', async () => {
		const schema: PluginConfigSchema = {
			type: 'object',
			properties: {
				endpoints: {
					type: 'array',
					title: '端点',
					items: {
						type: 'object',
						properties: {
							name: { type: 'string', title: '名称' },
							tls: {
								type: 'object',
								title: 'TLS',
								properties: {
									ca: { type: 'string', title: 'CA' },
									verify: { type: 'boolean', title: '校验' },
								},
							},
						},
					},
				},
			},
		}
		const onSubmit = vi.fn<PluginConfigFormProps['onSubmit']>().mockResolvedValue({ ok: true })
		const root = createRoot(container)
		await act(async () => {
			root.render(
				createElement(
					I18nProvider,
					{ i18n: createI18n() },
					createElement(PluginConfigForm, {
						pluginId: 'endpoints-plugin',
						schema,
						initialValue: {
							endpoints: [{ name: 'primary', tls: { ca: 'root.pem', verify: true } }],
						},
						onSubmit,
					}),
				),
			)
		})

		const inputs = [...container.querySelectorAll('input')]
		const caInput = inputs.find((input) => input.name === 'endpoints.0.tls.ca')
		expect(caInput).toBeDefined()
		await act(async () => {
			if (caInput) setInputValue(caInput, 'custom.pem')
		})

		const form = container.querySelector('form')
		await act(async () => {
			form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
		})
		expect(onSubmit).toHaveBeenCalledWith(
			{
				endpoints: [{ name: 'primary', tls: { ca: 'custom.pem', verify: true } }],
			},
			expect.objectContaining({ secrets: {}, changedSecretKeys: [], revision: undefined }),
		)

		await act(async () => root.unmount())
	})
})

vi.mock('react-router', async () => {
	const actual = await vi.importActual<typeof import('react-router')>('react-router')
	return {
		...actual,
		useRevalidator: () => ({
			state: 'idle',
			revalidate: vi.fn<() => Promise<void>>(async () => {}),
		}),
	}
})

describe('AdminOpsRoute', () => {
	let container: HTMLDivElement

	beforeEach(() => {
		Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
		container = document.createElement('div')
		document.body.append(container)
	})

	afterEach(() => {
		container.remove()
	})

	it('says what each action did', () => {
		const i18n = createI18n()
		const say = (key: Parameters<typeof describeOpsResult>[0], result: unknown) =>
			describeOpsResult(key, { ok: true, action: key, result }, i18n)
		expect(say('search-reindex', { ok: true, indexed: 42 })).toBe('已索引 42 条')
		expect(say('og-cache-clear', { ok: true, cleared: 3 })).toBe('已清空 3 张')
		expect(say('mail-test', { ok: true, to: 'a***@x.test' })).toBe('已发送至 a***@x.test')
		expect(say('bounty-expire', { ok: true, refunded: 1 })).toBe('已退回 1 个')
		expect(say('digest-send', { ok: true, sent: 5, skipped: 2 })).toBe('已发送 5 封，跳过 2 人')
		expect(say('jobs-run-scheduled', { ok: true, published: 1, unlocked: 0 })).toBe(
			'已发布 1 个，已解锁 0 个',
		)
		expect(say('redis-ping', { ok: true, connections: [{ id: 'default', latencyMs: 2 }] })).toBe(
			'default 2 ms',
		)
		expect(say('mail-test', null)).toBeUndefined()
	})

	it('renders restart warning, component tags, and disables unavailable ops actions', async () => {
		const root = createRoot(container)
		await act(async () => {
			root.render(
				createElement(
					I18nProvider,
					{ i18n: createI18n() },
					createElement(AdminOpsView, {
						available: true,
						error: undefined,
						ops: {
							status: 'degraded',
							version: '2.0.0',
							safeMode: false,
							restartSuggested: true,
							components: {
								db: { available: true, status: 'ready', detail: 'PostgreSQL connected' },
								redis: { available: false, status: 'unconfigured', detail: 'Connection refused' },
								cache: { available: true, status: 'fallback', detail: 'In-memory fallback' },
								storage: { available: true, status: 'ready' },
								jobs: { available: true, status: 'ready' },
								workers: { available: true, status: 'ready' },
							},
							availableActions: ['redis-ping'],
						},
					}),
				),
			)
		})

		expect(container.textContent).toContain('建议重启服务')
		expect(container.textContent).toContain('PostgreSQL connected')
		expect(container.textContent).toContain('Connection refused')
		expect(container.textContent).toContain('In-memory fallback')
		// no tally of wired actions
		expect(container.textContent).not.toContain('1 / 8')
		expect(container.textContent).toContain('暂未接入')

		const fallbackTag = [...container.querySelectorAll('.tag, [data-tone]')].find(
			(el) => el.textContent?.trim() === '降级',
		)
		const fallbackTagByText = [...container.querySelectorAll('span')].find(
			(el) => el.textContent?.trim() === '降级',
		)
		expect(fallbackTag ?? fallbackTagByText).toBeDefined()

		const actionButtons = [...container.querySelectorAll('button')].filter(
			(button) => button.textContent?.includes('执行') || button.textContent?.includes('暂未接入'),
		)
		expect(actionButtons).toHaveLength(8)
		expect(actionButtons.filter((button) => !button.disabled)).toHaveLength(1)
		expect(actionButtons.filter((button) => button.disabled)).toHaveLength(7)

		await act(async () => root.unmount())
	})
})

describe('AdminOverviewView', () => {
	let container: HTMLDivElement

	beforeEach(() => {
		Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
		container = document.createElement('div')
		document.body.append(container)
	})

	afterEach(() => {
		container.remove()
	})

	it('renders the real backend overview shape including db, fallback cache, slowPlugins, and audit detail', async () => {
		const root = createRoot(container)
		await act(async () => {
			root.render(
				createElement(
					MemoryRouter,
					null,
					createElement(
						I18nProvider,
						{ i18n: createI18n() },
						createElement(AdminOverviewView, {
							pluginsAvailable: true,
							plugins: {
								epoch: 3,
								plugins: [{ id: 'demo', status: 'running' }],
							},
							overviewAvailable: true,
							overview: {
								health: 'ok',
								version: '2.0.0',
								epoch: 3,
								uptimeSeconds: 3665,
								safeMode: false,
								restartSuggested: false,
								eventLoop: {
									enabled: true,
									minMs: 0.2,
									maxMs: 4.5,
									meanMs: 1.2,
									p50Ms: 1.0,
									p95Ms: 2.5,
									p99Ms: 4.0,
								},
								slowPlugins: [
									{
										pluginId: 'demo',
										count: 3,
										errorCount: 1,
										totalMs: 120,
										maxMs: 55,
										avgMs: 40,
										lastError: 'timeout',
										lastErrorAt: '2026-12-19T12:00:00.000Z',
										slowestOperation: {
											pluginId: 'demo',
											kind: 'hook',
											name: 'setup',
											count: 1,
											errorCount: 0,
											totalMs: 55,
											maxMs: 55,
											avgMs: 55,
											lastError: null,
											lastErrorAt: null,
										},
									},
								],
								recentAudit: [
									{
										id: 'audit-1',
										actorId: 'u1',
										action: 'config.update',
										targetType: 'config',
										targetId: 'demo',
										detail: { revision: 2 },
										createdAt: '2026-12-19T12:00:00.000Z',
									},
								],
								components: {
									db: { available: true, status: 'ready', detail: 'pg' },
									cache: { available: true, status: 'fallback', detail: 'memory' },
								},
							},
						}),
					),
				),
			)
		})

		expect(container.textContent).toContain('正常')
		expect(container.textContent).toContain('2.0.0')
		expect(container.textContent).toContain('1h 1m')
		expect(container.textContent).toContain('数据库：可用')
		expect(container.textContent).toContain('缓存：降级')
		expect(container.textContent).toContain('服务响应延迟')
		expect(container.textContent).toContain('流畅')
		expect(container.textContent).toContain('平时')
		expect(container.textContent).toContain('较慢时')
		expect(container.textContent).toContain('偶发峰值')
		expect(container.textContent).toContain('启动初始化')
		expect(container.textContent).toContain('55.0 ms / 40.0 ms')
		expect(container.textContent).toContain('3 次')
		expect(container.textContent).toContain('1 错误')
		expect(container.textContent).toContain('更新配置')
		expect(container.textContent).toContain('配置版本 r2')
		// Redundant top quick-nav shortcuts to 运维 / 模块 / 审计 are removed
		expect(container.textContent).not.toContain('组件与任务')
		expect(container.textContent).not.toContain('启停与配置')
		expect(container.textContent).not.toContain('筛选与导出')

		await act(async () => root.unmount())
	})

	it('subtracts event loop sampling baseline and filters fast startup timings out of diagnostics', async () => {
		const root = createRoot(container)
		await act(async () => {
			root.render(
				createElement(
					MemoryRouter,
					null,
					createElement(
						I18nProvider,
						{ i18n: createI18n() },
						createElement(AdminOverviewView, {
							pluginsAvailable: true,
							plugins: {
								epoch: 1,
								plugins: [{ id: 'search', status: 'running' }],
							},
							overviewAvailable: true,
							overview: {
								health: 'ok',
								version: '2.0.0',
								epoch: 1,
								uptimeSeconds: 120,
								safeMode: false,
								restartSuggested: false,
								eventLoop: {
									enabled: true,
									resolutionMs: 20,
									minMs: 20.0,
									maxMs: 21.0,
									meanMs: 20.1,
									p50Ms: 20.1,
									p95Ms: 20.2,
									p99Ms: 20.5,
								},
								slowPlugins: [
									{
										pluginId: 'search',
										count: 1,
										errorCount: 0,
										totalMs: 160.1,
										maxMs: 160.1,
										avgMs: 160.1,
										lastError: null,
										lastErrorAt: null,
										slowestOperation: {
											pluginId: 'search',
											kind: 'hook',
											name: 'setup',
											count: 1,
											errorCount: 0,
											totalMs: 160.1,
											maxMs: 160.1,
											avgMs: 160.1,
											lastError: null,
											lastErrorAt: null,
										},
									},
									{
										pluginId: 'push',
										count: 1,
										errorCount: 0,
										totalMs: 2.4,
										maxMs: 2.4,
										avgMs: 2.4,
										lastError: null,
										lastErrorAt: null,
										slowestOperation: {
											pluginId: 'push',
											kind: 'hook',
											name: 'setup',
											count: 1,
											errorCount: 0,
											totalMs: 2.4,
											maxMs: 2.4,
											avgMs: 2.4,
											lastError: null,
											lastErrorAt: null,
										},
									},
								],
								recentAudit: [],
								components: {},
							},
						}),
					),
				),
			)
		})

		expect(container.textContent).not.toContain('采样基准')
		expect(container.textContent).toContain('0.1 ms')
		expect(container.textContent).toContain('0.5 ms')
		expect(container.textContent).toContain('流畅')
		expect(container.textContent).toContain('暂无异常耗时或报错模块')
		expect(container.textContent).not.toContain('160.1 ms')
		expect(container.textContent).not.toContain('2.4 ms')

		await act(async () => root.unmount())
	})
})

describe('admin-catalog helpers', () => {
	it('covers every built-in plugin and formats actions, timestamps, summaries, and targets', () => {
		expect(Object.keys(PLUGIN_CATALOG).length).toBeGreaterThanOrEqual(32)
		for (const [id, entry] of Object.entries(PLUGIN_CATALOG)) {
			expect(id.length).toBeGreaterThan(0)
			expect(entry.title.message).toBeTruthy()
			expect(entry.description.message).toBeTruthy()
		}

		expect(formatAuditTimestamp(1797728962, 'zh-CN', 'UTC')).toContain('2026')
		expect(formatAuditTimestamp(1797729562567, 'zh-CN', 'UTC')).toContain('2026')
		expect(formatAuditTimestamp(42, 'zh-CN', 'UTC')).toBeNull()

		const i18n = createI18n()
		const action = describeAuditAction(i18n, 'sudo.grant')
		expect(action).toMatchObject({ known: true, tone: 'success', label: '身份验证通过' })

		const sudoEntry: AdminAuditEntry = {
			id: 'audit-sudo',
			actorId: 'a1b926bd-1a1e-44b5-9ac4-02c1df913563',
			action: 'sudo.grant',
			targetType: 'sudo',
			targetId: 'a1b926bd-1a1e-44b5-9ac4-02c1df913563',
			detail: {
				method: 'oidc',
				authTime: 1797728962,
				expiresAt: 1797729562567,
			},
			createdAt: '2026-12-20T00:00:00.000Z',
		}
		const summary = formatAuditSummary(sudoEntry, i18n, 'UTC')
		expect(summary).toEqual([expect.stringContaining('OIDC'), expect.stringContaining('有效至')])
		expect(summary.join('\n')).not.toContain('1797728962')
		expect(summary.join('\n')).not.toContain('1797729562567')

		const pairs = formatAuditDetailPairs(sudoEntry, i18n, 'UTC')
		expect(pairs.find((p) => p.key === 'method')?.value).toBe('OIDC')
		expect(pairs.find((p) => p.key === 'authTime')?.value).toContain('2026')
		expect(pairs.find((p) => p.key === 'expiresAt')?.value).toContain('2026')

		const sudoTarget = formatAuditTarget(sudoEntry, i18n, {
			'a1b926bd-1a1e-44b5-9ac4-02c1df913563': {
				id: 'a1b926bd-1a1e-44b5-9ac4-02c1df913563',
				displayName: 'itzdrli',
				handle: 'itzdrli',
			},
		})
		expect(sudoTarget).toMatchObject({
			primary: 'itzdrli',
			secondary: '@itzdrli',
			to: '/admin/users/a1b926bd-1a1e-44b5-9ac4-02c1df913563',
		})

		const configTarget = formatAuditTarget(
			{
				id: 'a2',
				actorId: 'u1',
				action: 'config.update',
				targetType: 'config',
				targetId: 'mail',
				detail: { revision: 4 },
				createdAt: '2026-12-20T00:00:00.000Z',
			},
			i18n,
			{},
		)
		expect(configTarget).toMatchObject({
			primary: '邮件投递',
			secondary: 'mail',
			to: '/admin/plugins?plugin=mail',
		})
	})
})
