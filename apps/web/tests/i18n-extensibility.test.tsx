import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { I18nProvider } from '@lingui/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-router', async (importOriginal) => {
	const actual = await importOriginal<typeof import('react-router')>()
	return { ...actual, useRevalidator: () => ({ revalidate: vi.fn<() => void>() }) }
})
import { createI18n } from '../app/lib/i18n'
import { localizeBody } from '../app/lib/notices'
import { roleLabel } from '../app/lib/roles'
import { permissionGroupLabel, permissionNodeLabel } from '../app/lib/permission-labels'
import { localizeConfigSchema } from '../app/lib/config-schema-i18n'
import {
	installedPluginMessages,
	setInstalledPluginMessages,
} from '../app/lib/installed-plugins.server'
import { LocaleSwitcher } from '../app/components/shell/locale-switcher'

function samplePayload() {
	return {
		site: {
			name: 'Pluxum',
			tagline: '万物皆插件',
			description: '默认简介',
			defaultTheme: 'nord',
			i18n: { en: { tagline: 'Everything is a module', description: 'Modular forum' } },
		},
		auth: {
			providerLabel: '统一登录',
			providerLabelI18n: { en: 'Sign in with SSO' },
		},
		footer: {
			groups: [
				{
					title: '社区',
					titleI18n: { en: 'Community' },
					links: [{ label: '关于', labelI18n: { en: 'About' }, href: '/about' }],
				},
			],
			icons: [
				{
					icon: 'link',
					label: '官网',
					labelI18n: { en: 'Website' },
					href: 'https://example.com',
				},
			],
			notes: ['版权所有'],
			notesI18n: { en: ['All rights reserved'] },
			siteLinks: false,
		},
		stream: {
			id: 'c1',
			slug: 'stream',
			name: '动态',
			i18n: { en: { name: 'Notes' } },
		},
		roleList: [
			{
				id: 'custom',
				name: '赞助者',
				i18n: { en: { name: 'Sponsor' } },
				weight: 200,
				color: null,
				badge: true,
			},
		],
	}
}

// Use a lightweight mock catalog in English to test wiring without depending on Vite `.po` transform.
const enMessages = {
	// These mirror Lingui descriptor IDs/messages when uncompiled in unit tests.
	论坛核心: ['Forum Core'],
	查看版块: ['View categories'],
	站点信息: ['Site info'],
	站点名称: ['Site name'],
	多语言翻译: ['Translations'],
	语言: ['Language'],
	管理员: ['Admin'],
	成员: ['Member'],
}

describe('i18n extensibility and content projection', () => {
	afterEach(() => {
		setInstalledPluginMessages({ listWebFrontends: () => [] })
	})

	it('merges installed plugin messages along the locale fallback chain', () => {
		setInstalledPluginMessages({
			listWebFrontends: () => [
				{
					id: 'guestbook',
					module: null,
					bundle: {
						dir: '/tmp/gb',
						mountId: 'gb-1',
						serverPath: '/tmp/gb/client.mjs',
						hasStyle: false,
						messages: {
							'zh-CN': { 'guestbook.title': '留言板', 'guestbook.onlyZh': '中文' },
							en: { 'guestbook.title': 'Guestbook', 'guestbook.onlyEn': 'English only' },
						},
					},
				},
			],
		})
		// Fallback chain for `en` pulls `zh-CN` first, then overrides with `en`.
		expect(installedPluginMessages('en')).toEqual({
			'guestbook.title': ['Guestbook'],
			'guestbook.onlyZh': ['中文'],
			'guestbook.onlyEn': ['English only'],
		})
	})

	it('projects content i18n on public responses and preserves base fields on admin responses', () => {
		const i18n = createI18n('en', enMessages)

		const pub = samplePayload()
		localizeBody(i18n, pub, { projectContent: true })
		expect(pub.site.tagline).toBe('Everything is a module')
		expect(pub.site.description).toBe('Modular forum')
		expect(pub.auth.providerLabel).toBe('Sign in with SSO')
		expect(pub.footer.groups[0]?.title).toBe('Community')
		expect(pub.footer.groups[0]?.links[0]?.label).toBe('About')
		expect(pub.footer.icons[0]?.label).toBe('Website')
		expect(pub.footer.notes).toEqual(['All rights reserved'])
		expect(pub.stream.name).toBe('Notes')
		expect(pub.roleList[0]?.name).toBe('Sponsor')

		const admin = samplePayload()
		localizeBody(i18n, admin, { projectContent: false })
		expect(admin.stream.name).toBe('动态')
		expect(admin.roleList[0]?.name).toBe('赞助者')
		expect(admin.site.tagline).toBe('万物皆插件')
	})

	it('prefers explicit role i18n over built-in label and raw name', () => {
		const i18n = createI18n('en', enMessages)
		const roles = [
			{
				id: 'admin',
				name: '管理员',
				i18n: { en: { name: 'Site Owner' } },
				weight: 1000,
				color: null,
				badge: true,
			},
			{
				id: 'member',
				name: '成员',
				weight: 100,
				color: null,
				badge: false,
			},
			{
				id: 'vip',
				name: '贵宾',
				weight: 200,
				color: null,
				badge: false,
			},
		]
		expect(roleLabel(i18n, 'admin', roles)).toBe('Site Owner')
		expect(roleLabel(i18n, 'member', roles)).toBe('成员')
		expect(roleLabel(i18n, 'vip', roles)).toBe('贵宾')
	})

	it('prefers third-party labelI18n and x-i18n in permission and config schema localizers', () => {
		const i18n = createI18n('en', enMessages)
		expect(
			permissionGroupLabel(i18n, {
				id: 'custom-ext',
				label: '自定义',
				labelI18n: { en: 'Custom ext' },
			}),
		).toBe('Custom ext')
		expect(
			permissionNodeLabel(i18n, {
				node: 'custom.act',
				label: '执行操作',
				labelI18n: { en: 'Run action' },
				description: '',
			}),
		).toBe('Run action')

		const localized = localizeConfigSchema(
			{
				type: 'object',
				properties: {
					greeting: {
						type: 'string',
						title: '问候语',
						'x-i18n': { en: { title: 'Greeting', description: 'Shown on welcome banner' } },
					},
				},
			},
			i18n,
		)
		expect(localized.properties?.greeting?.title).toBe('Greeting')
		expect(localized.properties?.greeting?.description).toBe('Shown on welcome banner')
	})

	it('renders native locale names on LocaleSwitcher buttons', () => {
		const i18n = createI18n('en', enMessages)
		const html = renderToStaticMarkup(
			<MemoryRouter>
				<I18nProvider i18n={i18n}>
					<LocaleSwitcher />
				</I18nProvider>
			</MemoryRouter>,
		)
		expect(html).toContain('aria-label="简体中文"')
		expect(html).toContain('aria-label="English"')
		expect(html).toContain('aria-pressed="true"')
	})
})
