import { ForumApiPlugin, CORE_MIGRATIONS_DIR, ForumCorePlugin } from '@pluxum/core'
import { noticeDetail, type ForumNotification } from '@pluxum/domain'
import { PgSecretStore } from '@pluxum/runtime'
import {
	createFakeAuthPlugin,
	createForumTestClient as client,
	createTestRuntime,
} from '@pluxum/runtime/testing'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
	ForumMailPlugin,
	MAIL_CHANNEL_ID,
	MAIL_EXT_ID,
	MAIL_MIGRATIONS_DIR,
	notificationMail,
	SMTP_PASSWORD_KEY,
} from '../../src/index.ts'
import { MailQueue } from '../../src/mail/smtp.ts'
import { startSmtpServer } from './smtp-server.ts'

const FakeAuth = createFakeAuthPlugin({ publicOrigin: 'https://forum.test' })

/** The readable text of a raw MIME message: every part decoded, headers included. */
function textOf(raw: string): string {
	const decoded: string[] = [raw]
	for (const part of raw.split(/\n--[^\n]+\n/)) {
		const split = part.indexOf('\n\n')
		if (split < 0) continue
		const headers = part.slice(0, split).toLowerCase()
		const body = part.slice(split + 2)
		if (headers.includes('content-transfer-encoding: base64')) {
			decoded.push(Buffer.from(body.replaceAll(/\s/g, ''), 'base64').toString('utf8'))
		} else if (headers.includes('content-transfer-encoding: quoted-printable')) {
			const bytes = body
				.replaceAll(/=\n/g, '')
				.replaceAll(/=([0-9A-F]{2})/gi, (_, hex: string) => `%${hex}`)
			try {
				decoded.push(decodeURIComponent(bytes))
			} catch {
				decoded.push(body)
			}
		}
	}
	// Encoded-word subjects: =?UTF-8?B?...?=
	for (const match of raw.matchAll(/=\?utf-8\?b\?([^?]+)\?=/gi)) {
		decoded.push(Buffer.from(match[1] ?? '', 'base64').toString('utf8'))
	}
	return decoded.join('\n')
}

const EXT = `/ext/${MAIL_EXT_ID}`

async function boot(options: { password?: string } = {}) {
	const queues = new Set<MailQueue>()
	const rawPush: unknown = Object.getOwnPropertyDescriptor(MailQueue.prototype, 'push')?.value
	if (typeof rawPush !== 'function') throw new Error('MailQueue.prototype.push missing')
	const pushSpy = vi.spyOn(MailQueue.prototype, 'push').mockImplementation(function (
		this: MailQueue,
		message,
	) {
		queues.add(this)
		return Boolean(Reflect.apply(rawPush, this, [message]))
	})
	onTestFinished(() => pushSpy.mockRestore())

	const smtp = await startSmtpServer(options)
	onTestFinished(() => smtp.close())

	const harness = await createTestRuntime()
	onTestFinished(() => harness.close())
	harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
	harness.register(FakeAuth)
	harness.register(ForumApiPlugin)
	harness.register(ForumMailPlugin, { migrations: MAIL_MIGRATIONS_DIR })
	await harness.runtime.startAll()

	const core = harness.runtime.getService('forum')
	if (!core) throw new Error('the forum service is not active')
	const signUp = async (name: string) =>
		(await core.ensureUser({ subject: `test:${name}`, displayName: name })).unwrap()
	const configure = (set: Record<string, unknown> = {}) =>
		harness.runtime.updateConfig('mail', {
			enabled: true,
			host: '127.0.0.1',
			port: smtp.port,
			security: 'none',
			fromAddress: 'noreply@forum.test',
			...set,
		})
	const idle = async () => {
		await Promise.all([...queues].map((queue) => queue.idle()))
	}
	return { harness, core, smtp, signUp, configure, idle }
}

function notice(recipientId: string, title: string): ForumNotification {
	return {
		id: crypto.randomUUID(),
		recipientId,
		kind: 'thread.reply',
		title,
		body: '回复的摘要',
		path: '/t/1001/2',
		createdAt: new Date().toISOString(),
	}
}

describe('forum mail plugin', () => {
	it('mails notifications to the address from the identity provider unless switched off', async () => {
		const { harness, core, smtp, signUp, configure, idle } = await boot()
		const alice = await signUp('Alice')
		const asAlice = client(harness, alice.id)

		// Off until configured; the address comes from the provider, none yet.
		expect((await asAlice.get(`${EXT}/address`)).body).toEqual({
			available: false,
			email: null,
			enabled: true,
			locale: null,
		})
		await configure()

		// Without an address from the provider nothing is sent.
		expect(await core.deliverNotification(notice(alice.id, '没有邮箱'))).toContain(MAIL_CHANNEL_ID)
		await idle()
		expect(smtp.mails).toHaveLength(0)

		await core.setContactEmail(alice.id, 'Alice@Example.COM')
		expect((await asAlice.get(`${EXT}/address`)).body).toEqual({
			available: true,
			email: 'Alice@Example.COM',
			enabled: true,
			locale: null,
		})
		await core.deliverNotification(notice(alice.id, 'Bob 回复了你的主题《测试》'))
		await idle()
		expect(smtp.mails).toHaveLength(1)
		expect(smtp.mails[0]?.to).toEqual(['<Alice@example.com>'])
		const text = textOf(smtp.mails[0]?.data ?? '')
		expect(text).toContain('Bob 回复了你的主题《测试》')
		expect(text).toContain('https://forum.test/t/1001/2')
		expect(smtp.mails[0]?.from).toBe('<noreply@forum.test>')

		// Switched off: no more mail; back on: mail again.
		expect((await asAlice.post(`${EXT}/preference`, { enabled: false })).body.enabled).toBe(false)
		await core.deliverNotification(notice(alice.id, '关掉了'))
		await idle()
		expect(smtp.mails).toHaveLength(1)
		expect((await asAlice.post(`${EXT}/preference`, { enabled: true })).body.enabled).toBe(true)
		await core.deliverNotification(notice(alice.id, '又开了'))
		await idle()
		expect(smtp.mails).toHaveLength(2)

		// The provider stops sharing the address: nothing is sent.
		await core.setContactEmail(alice.id, null)
		await core.deliverNotification(notice(alice.id, '邮箱没了'))
		await idle()
		expect(smtp.mails).toHaveLength(2)
	})

	it('sends a test mail and reports why it could not', async () => {
		const { harness, core, smtp, signUp, configure } = await boot()
		const alice = await signUp('Alice')
		const sendTest = async () => harness.runtime.getService('mail')?.sendTest(alice.id)

		await expect(sendTest()).rejects.toThrow('switched off')
		await configure()
		await expect(sendTest()).rejects.toThrow('no email address')

		await core.setContactEmail(alice.id, 'alice@example.com')
		expect((await sendTest())?.to).toMatch(/^a.*\*.*@/)
		expect(smtp.mails).toHaveLength(1)
		expect(smtp.mails[0]?.to).toEqual(['<alice@example.com>'])
		expect(textOf(smtp.mails[0]?.data ?? '')).toContain(
			'这是一封测试邮件：Pluxum 的 SMTP 设置可以正常发信。',
		)

		// Nobody listens there: the SMTP error reaches the caller instead of the log.
		await configure({ port: 1 })
		await expect(sendTest()).rejects.toThrow('ECONNREFUSED')
	})

	it('applies saved templates and respects the recipient language and opt-out', async () => {
		const { harness, core, smtp, signUp, configure, idle } = await boot()
		const recipient = await signUp('Recipient')
		const asRecipient = client(harness, recipient.id)
		await core.setContactEmail(recipient.id, 'recipient@example.com')
		await configure({
			defaultLocale: 'en',
			templates: {
				en: {
					notificationSubject: '[{siteName}] {title}',
					notificationBody: 'New activity at {siteName}\n\n{title}\n\n{body}',
					viewLabel: 'Open thread',
				},
			},
		})
		await expect(
			configure({ templates: { en: { notificationSubject: '{unknown}' } } }),
		).rejects.toThrow(/可用占位符/)
		await expect(configure({ templatesEn: { notificationSubject: '{unknown}' } })).rejects.toThrow(
			/可用占位符/,
		)
		const detail = noticeDetail('notice.reply.topic', { actor: 'Alex', title: 'Test' })
		const notification = {
			...notice(recipient.id, detail.title),
			titleKey: detail.key,
			titleParams: detail.params,
		}

		await core.deliverNotification(notification)
		await idle()
		const english = textOf(smtp.mails[0]?.data ?? '')
		expect(english).toContain('Alex replied to your thread')
		expect(english).toContain('New activity at Pluxum')
		expect(english).toContain('Open thread')
		expect(english).toContain('回复的摘要')

		await asRecipient.post(`${EXT}/preference`, { enabled: false })
		expect((await asRecipient.post(`${EXT}/preference`, { locale: 'zh-CN' })).body).toMatchObject({
			enabled: false,
			locale: 'zh-CN',
		})
		await core.deliverNotification(notification)
		await idle()
		expect(smtp.mails).toHaveLength(1)

		expect((await asRecipient.post(`${EXT}/preference`, { enabled: true })).body.locale).toBe(
			'zh-CN',
		)
		await core.deliverNotification(notification)
		await idle()
		expect(textOf(smtp.mails[1]?.data ?? '')).toContain(detail.title)

		await asRecipient.post(`${EXT}/preference`, { locale: null })
		await core.deliverNotification(notification)
		await idle()
		expect(textOf(smtp.mails[2]?.data ?? '')).toContain('Alex replied to your thread')
	})

	it('logs in with the password kept in secrets, and stays off without it', async () => {
		const { harness, core, smtp, signUp, configure, idle } = await boot({ password: 'hunter2' })
		const bob = await signUp('Bob')
		const asBob = client(harness, bob.id)
		await core.setContactEmail(bob.id, 'bob@example.com')
		await configure({ username: 'forum' })
		// A login without a password: mail stays off.
		expect((await asBob.get(`${EXT}/address`)).body.available).toBe(false)

		await new PgSecretStore(harness.db, harness.keyring).set('mail', SMTP_PASSWORD_KEY, 'hunter2')
		await configure({ username: 'forum', fromName: 'Pluxum' })
		expect((await asBob.get(`${EXT}/address`)).body.available).toBe(true)
		await core.deliverNotification(notice(bob.id, '登录发信'))
		await idle()
		expect(smtp.logins).toEqual(['forum'])
		expect(smtp.mails).toHaveLength(1)
		expect(textOf(smtp.mails[0]?.data ?? '')).toContain('Pluxum')
	})
})

describe('mail composition', () => {
	it('escapes notification text in HTML and leaves links out without a site address', () => {
		const message = notificationMail(
			'a@example.org',
			{ ...notice('00000000-0000-4000-8000-000000000000', '<b>标题</b>'), path: '/t/1/1' },
			{ name: 'Pluxum', url: undefined, theme: 'nord', logo: '/pwa-192.png' },
		)
		expect(message.html).toContain('&lt;b&gt;标题&lt;/b&gt;')
		expect(message.html).not.toContain('<b>标题')
		expect(message.text).not.toContain('http')
	})

	it('unsubscribes through the signed link in the mail, and only through it', async () => {
		const { harness, core, smtp, signUp, configure, idle } = await boot()
		await configure()
		const alice = await signUp('Alice')
		await core.setContactEmail(alice.id, 'alice@example.org')
		await core.deliverNotification(notice(alice.id, '有新回复'))
		await idle()
		const mail = textOf(smtp.mails[0]?.data ?? '')
		expect(mail).toMatch(/List-Unsubscribe-Post: List-Unsubscribe=One-Click/i)
		const link = /https:\/\/forum\.test\/unsubscribe\?token=[^\s"<>]+/.exec(mail)?.[0]
		const token = new URL(link ?? '').searchParams.get('token') ?? ''

		const guest = client(harness, undefined)
		const check = (value: string) =>
			guest.get(`${EXT}/unsubscribe-check?${new URLSearchParams({ token: value })}`)
		expect((await check(token)).body).toEqual({ valid: true, scope: 'mail' })
		expect((await check(`${token.slice(0, -4)}AAAA`)).body).toEqual({ valid: false, scope: null })
		const forged = await guest.post(`${EXT}/unsubscribe`, { token: `${token.slice(0, -4)}AAAA` })
		expect(forged.status).toBe(422)

		// Opening the link changed nothing; confirming does.
		expect((await client(harness, alice.id).get(`${EXT}/address`)).body.enabled).toBe(true)
		expect((await guest.post(`${EXT}/unsubscribe`, { token })).status).toBe(200)
		expect((await client(harness, alice.id).get(`${EXT}/address`)).body.enabled).toBe(false)
	})
})
