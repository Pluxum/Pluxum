import { ForumCorePlugin } from '@pluxum/core'
import { createTestHost } from '@pluxel/test'
import { elysia } from '@pluxel/services/elysia'
import { pglite } from '@pluxel/services/pg/pglite'
import { describe, expect, it } from 'vitest'
import { ForumFooterPlugin } from '../src'
import { FooterWorkbench } from '../src/workbench'

describe('forum footer plugin', () => {
	it('puts its configured links and notes in the core footer, and withdraws them when stopped', async () => {
		const host = await createTestHost({
			services: [pglite({ dataDir: 'memory://' })],
		})
		await host.commit((change) => {
			change.start(ForumCorePlugin.nodeAddress())
			change.start(ForumFooterPlugin.nodeAddress(), {
				initialConfig: {
					groups: [{ title: '社区', links: [{ label: '版规', href: '/t/rules' }] }],
					icons: [{ icon: 'mail', label: '联系', href: 'https://example.com/contact' }],
					notes: ['© 2026 Pluxum'],
				},
			})
		})
		const core = host.require(ForumCorePlugin.nodeAddress())
		const footer = core.footer()
		expect(footer.groups).toEqual([{ title: '社区', links: [{ label: '版规', href: '/t/rules' }] }])
		expect(footer.icons.map((icon) => icon.href)).toContain('https://example.com/contact')
		expect(footer.notes).toEqual(['© 2026 Pluxum'])

		// A saved change replaces what the footer shows right away.
		const saved = await host.config.patch(ForumFooterPlugin.nodeAddress(), {
			set: { groups: [], icons: [], notes: ['新的附注'] },
		})
		expect(saved).toMatchObject({ ok: true, application: 'applied' })
		expect(core.footer().groups).toEqual([])
		expect(core.footer().notes).toEqual(['新的附注'])
		expect(core.footer().siteLinks).toBe(false)

		// The site links column is an option of its own.
		await host.config.patch(ForumFooterPlugin.nodeAddress(), {
			set: { siteLinks: true, notes: [] },
		})
		expect(core.footer().siteLinks).toBe(true)
		await host.config.patch(ForumFooterPlugin.nodeAddress(), { set: { siteLinks: false } })

		await host.stop(ForumFooterPlugin.nodeAddress())
		expect(core.footer().groups).toEqual([])
		expect(core.footer().notes).toEqual([])
	})

	it('publishes live footer status in Workbench', async () => {
		await using host = await createTestHost({
			workbench: true,
			services: [elysia(), pglite({ dataDir: 'memory://' })],
		})
		await host.commit((change) => {
			change.start(ForumCorePlugin.nodeAddress())
			change.start(ForumFooterPlugin.nodeAddress(), {
				initialConfig: {
					siteLinks: true,
					groups: [{ title: '社区', links: [{ label: '版规', href: '/t/rules' }] }],
					notes: ['© 2026 Pluxum'],
				},
			})
		})

		using opened = await host.workbench.open({
			target: ForumFooterPlugin.nodeAddress(),
			entry: FooterWorkbench.footer,
			location: '/forum/footer',
			principal: { provider: 'local', subject: 'local' },
		})
		let changes = 0
		expect(
			await opened.root.subscribeDto(() => {
				changes += 1
			}),
		).toMatchObject({ ok: true })
		expect(await opened.root.loadDto()).toMatchObject({
			ok: true,
			data: {
				status: {
					siteLinks: true,
					groups: 1,
					links: 1,
					icons: 0,
					notes: 1,
					groupTitles: ['社区'],
				},
			},
		})

		await host.config.patch(ForumFooterPlugin.nodeAddress(), {
			set: {
				siteLinks: false,
				groups: [
					{
						title: '关于',
						links: [
							{ label: '简介', href: '/t/about' },
							{ label: '帮助', href: '/t/help' },
						],
					},
				],
				icons: [{ icon: 'github', label: 'GitHub', href: 'https://github.com/PluxelJS/pluxel' }],
				notes: [],
			},
		})
		expect(changes).toBeGreaterThan(0)
		expect(await opened.root.loadDto()).toMatchObject({
			ok: true,
			data: {
				status: {
					siteLinks: false,
					groups: 1,
					links: 2,
					icons: 1,
					notes: 0,
					groupTitles: ['关于'],
				},
			},
		})
	})
})
