import { createTestRuntime } from '@pluxum/runtime/testing'
import { expect, it } from 'vitest'
import {
	CORE_MIGRATIONS_DIR,
	ForumCorePlugin,
	ForumFooterPlugin,
	isFooterHref,
} from '../../src/index.ts'

it('accepts forum paths, http(s), mailto, tel, and sms while refusing unsafe hrefs', () => {
	expect(isFooterHref('/t/rules')).toBe(true)
	expect(isFooterHref('https://example.com')).toBe(true)
	expect(isFooterHref('http://example.com/about')).toBe(true)
	expect(isFooterHref('mailto:me@itzdrli.cc')).toBe(true)
	expect(isFooterHref('mailto:me@itzdrli.cc?subject=Hi')).toBe(true)
	expect(isFooterHref('tel:+8613800138000')).toBe(true)
	expect(isFooterHref('sms:+8613800138000')).toBe(true)

	expect(isFooterHref('')).toBe(false)
	expect(isFooterHref('//evil.example')).toBe(false)
	expect(isFooterHref('/\\evil.example')).toBe(false)
	expect(isFooterHref('javascript:alert(1)')).toBe(false)
	expect(isFooterHref('data:text/html,hi')).toBe(false)
	expect(isFooterHref('mailto:')).toBe(false)
	expect(isFooterHref('mailto:not-an-email')).toBe(false)
	expect(isFooterHref('tel:')).toBe(false)
	expect(isFooterHref('sms:')).toBe(false)
})

it('keeps the core footer in step with its config and withdraws it when stopped', async () => {
	await using harness = await createTestRuntime()
	harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
	harness.register(ForumFooterPlugin, {
		initialConfig: {
			groups: [{ title: '社区', links: [{ label: '版规', href: '/t/rules' }] }],
			icons: [
				{ icon: 'mail', label: '联系', href: 'https://example.com/contact' },
				{ icon: 'mail', label: '邮箱', href: 'mailto:me@itzdrli.cc' },
			],
			notes: ['© 2026 Pluxum'],
		},
	})
	await harness.runtime.startAll()
	const core = harness.runtime.getService('forum')
	if (!core) throw new Error('the forum service is not active')
	expect(core.footer().groups).toEqual([
		{ title: '社区', links: [{ label: '版规', href: '/t/rules' }] },
	])
	expect(core.footer().icons.map((icon) => icon.href)).toEqual([
		'https://example.com/contact',
		'mailto:me@itzdrli.cc',
	])
	expect(core.footer().notes).toEqual(['© 2026 Pluxum'])

	await harness.runtime.updateConfig('footer', { siteLinks: true, notes: ['新的附注'] })
	expect(core.footer().groups).toEqual([])
	expect(core.footer().icons).toEqual([])
	expect(core.footer().siteLinks).toBe(true)
	expect(core.footer().notes).toEqual(['新的附注'])

	await harness.runtime.stop('footer')
	expect(core.footer().siteLinks).toBe(false)
	expect(core.footer().notes).toEqual([])
})
