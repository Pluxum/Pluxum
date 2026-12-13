import { CORE_MIGRATIONS_DIR, ForumCorePlugin } from '@pluxum/core'
import { createTestRuntime } from '@pluxum/runtime/testing'
import { expect, it } from 'vitest'
import { ForumFooterPlugin } from '../src'

it('keeps the core footer in step with its config and withdraws it when stopped', async () => {
	await using harness = await createTestRuntime()
	harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
	harness.register(ForumFooterPlugin, {
		initialConfig: {
			groups: [{ title: '社区', links: [{ label: '版规', href: '/t/rules' }] }],
			icons: [{ icon: 'mail', label: '联系', href: 'https://example.com/contact' }],
			notes: ['© 2026 Pluxum'],
		},
	})
	await harness.runtime.startAll()
	const core = harness.runtime.getService('forum')
	if (!core) throw new Error('the forum service is not active')
	expect(core.footer().groups).toEqual([
		{ title: '社区', links: [{ label: '版规', href: '/t/rules' }] },
	])
	expect(core.footer().icons.map((icon) => icon.href)).toContain('https://example.com/contact')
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
