import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { digestMail } from '../../src/digest/mail.ts'
import type { RecapItem } from '../../src/digest/recap.ts'
import { linkTo } from '../../src/mail/compose.ts'
import { MAIL_THEMES } from '../../src/mail/theme.ts'

const ANN = '6f9619ff-8b86-4011-b42d-00c04fc964ff'

function item(set: Partial<RecapItem> = {}): RecapItem {
	return {
		threadId: 't1',
		threadRef: '1001',
		title: '标题',
		category: { slug: 'general', name: '综合' },
		started: false,
		newReplies: 3,
		directReplies: 0,
		people: 2,
		firstFloor: 4,
		speaker: { id: ANN, handle: 'ann', displayName: 'Ann' },
		excerpt: '摘要',
		...set,
	}
}

const BASE = {
	to: 'bob@example.com',
	userId: 'u2',
	since: new Date('2026-12-09T20:00:00Z'),
	awayDays: 7,
	site: { name: 'Pluxum', url: 'https://forum.example', theme: 'nord', logo: '/pwa-192.png' },
	locale: 'zh-CN',
	timeZone: 'Asia/Shanghai',
	unsubscribeUrl: 'https://forum.example/unsubscribe?token=x',
} as const

describe('digestMail', () => {
	it('names the first thread in the subject and links to the first new floor', () => {
		const mail = digestMail({
			...BASE,
			recap: { involved: [item({ directReplies: 1 })], highlights: [item({ title: '别的' })] },
		})
		expect(mail.subject).toBe('「标题」有 3 条新回复，还有 1 个话题')
		expect(mail.text).toContain('12月10日以来')
		expect(mail.text).toContain('综合 · 3 条新回复 · 1 条回复你 · 2 人参与')
		expect(mail.html).toContain('href="https://forum.example/t/1001/4"')
		expect(mail.html).toContain('href="https://forum.example/settings"')
		expect(mail.headers?.['List-Unsubscribe']).toBe(`<${BASE.unsubscribeUrl}>`)
	})

	it('rejects backslash cross-origin paths in linkTo', () => {
		expect(linkTo(BASE.site, '/\\evil.com')).toBeUndefined()
		expect(linkTo(BASE.site, '//evil.com')).toBeUndefined()
		expect(linkTo(BASE.site, '/t/1001')).toBe('https://forum.example/t/1001')
	})

	it('shows the picture of who wrote last, or their initial', () => {
		const file = '/api/forum/ext/forum-attachments/files/a1'
		const htmlOf = (speaker: Partial<RecapItem['speaker']>, url: string | undefined) =>
			digestMail({
				...BASE,
				site: { ...BASE.site, url },
				recap: { involved: [item({ speaker: { ...item().speaker, ...speaker } })], highlights: [] },
			}).html
		expect(htmlOf({}, BASE.site.url)).toContain(
			`src="https://forum.example/api/forum/avatars/${ANN}.png" width="26" height="26" alt=""`,
		)
		expect(htmlOf({ ext: { 'forum-attachments': { avatarUrl: file } } }, BASE.site.url)).toContain(
			`src="https://forum.example${file}"`,
		)
		expect(htmlOf({ id: '' }, BASE.site.url)).toContain('>A</div>')
		// Without a public address nothing can be linked to, pictures included.
		expect(htmlOf({}, undefined)).toContain('>A</div>')
	})

	it('is worded in English and escapes what members wrote', () => {
		const mail = digestMail({
			...BASE,
			locale: 'en',
			unsubscribeUrl: null,
			recap: {
				involved: [],
				highlights: [item({ title: '<b>x</b>', excerpt: '<img src=x>', newReplies: 1 }), item()],
			},
		})
		expect(mail.subject).toBe('<b>x</b>, and 1 more thread')
		expect(mail.text).toContain('Since December 10')
		expect(mail.text).toContain('1 new reply')
		expect(mail.html).toContain('&lt;b&gt;x&lt;/b&gt;')
		expect(mail.html).not.toContain('<img src=x')
		expect(mail.headers).toBeUndefined()
	})

	it('localizes category names when i18n overrides are present', () => {
		const mail = digestMail({
			...BASE,
			locale: 'en',
			recap: {
				involved: [
					item({
						category: {
							slug: 'general',
							name: '综合',
							i18n: { en: { name: 'General' } },
						},
					}),
				],
				highlights: [],
			},
		})
		expect(mail.text).toContain('General · 3 new replies')
		expect(mail.html).toContain('General')
		expect(mail.text).not.toContain('综合 · 3 new replies')
	})
})

it('wears the colours of the forum themes', () => {
	const css = readFileSync(new URL('../../../../apps/web/app/app.css', import.meta.url), 'utf8')
	const variables = {
		page: 'page',
		panel: 'panel',
		control: 'control',
		line: 'line',
		weak: 'text-weak',
		text: 'text',
		strong: 'text-strong',
		faint: 'text-faint',
		accent: 'accent',
	}
	for (const [theme, colours] of Object.entries(MAIL_THEMES)) {
		const block = css.split(`[data-theme='${theme}'] {`)[1]?.split('}')[0] ?? ''
		const inCss = Object.fromEntries(
			Object.entries(variables).map(([role, name]) => [
				role,
				new RegExp(`--c-${name}: (#[0-9a-f]{6});`).exec(block)?.[1],
			]),
		)
		expect(colours).toEqual(inCss)
	}
})
