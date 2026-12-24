import { ForumApiPlugin, CORE_MIGRATIONS_DIR, ForumCorePlugin } from '@pluxum/core'
import { ForumPostsPlugin, POSTS_MIGRATIONS_DIR } from '@pluxum/posts'
import {
	createFakeAuthPlugin,
	createForumTestClient as client,
	createTestRuntime,
} from '@pluxum/runtime/testing'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { DIGEST_MIGRATIONS_DIR, ForumDigestPlugin } from '../../src/index.ts'

const FakeAuth = createFakeAuthPlugin({ publicOrigin: 'https://forum.example' })
const DAY = 86_400_000
const EXT = '/ext/forum-digest'

/** Runs `work` with the plugin's clock `days` from now; PostgreSQL's own clock stays. */
const at = async <T>(days: number, work: () => Promise<T>): Promise<T> => {
	const now = Date.now() + days * DAY
	const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
	try {
		return await work()
	} finally {
		clock.mockRestore()
	}
}

async function boot() {
	const mails: Array<Readonly<{ to: string; subject: string; text: string }>> = []
	const harness = await createTestRuntime()
	onTestFinished(() => harness.close())
	harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
	harness.register(FakeAuth)
	harness.register(ForumApiPlugin)
	harness.register(ForumPostsPlugin, { migrations: POSTS_MIGRATIONS_DIR })
	harness.register(ForumDigestPlugin, { migrations: DIGEST_MIGRATIONS_DIR })
	await harness.runtime.startAll()

	const core = harness.runtime.getService('forum')
	const auth = harness.runtime.getService('auth')
	const digest = harness.runtime.getService('digest')
	if (!core || !auth || !digest) throw new Error('a service is not active')
	auth.registerMailer({
		canSend: () => true,
		sendTransactional: (message) => {
			mails.push(message)
			return true
		},
	})

	const signUp = async (name: string) => {
		const user = (await core.ensureUser({ subject: `test:${name}`, displayName: name })).unwrap()
		return { id: user.id, api: client(harness, user.id), who: () => core.principalOf(user.id) }
	}
	const admin = await signUp('Admin')
	;(await core.grantRole(admin.id, 'admin')).unwrap()
	const [bob, carol] = [await signUp('Bob'), await signUp('Carol')]
	const adminP = await admin.who()
	const talk = (await core.createCategory(adminP, { name: 'Talk', slug: 'talk' })).unwrap()
	const secret = (await core.createCategory(adminP, { name: 'Secret', slug: 'secret' })).unwrap()
	const grant = async (role: string, value: boolean) =>
		(
			await core.setRoleGrant(adminP, role, {
				node: 'category.view',
				categoryId: secret.id,
				value,
			})
		).unwrap()
	await grant('guest', false)
	await grant('member', false)
	await grant('admin', true)
	const post = async (by: typeof admin, threadId: string, body: string) =>
		(await core.createPost(await by.who(), { threadId, body })).unwrap()
	const start = async (by: typeof admin, categoryId: string, title: string) =>
		(await core.createThread(await by.who(), { categoryId, title, body: `关于${title}` })).unwrap()
	return { core, digest, mails, admin, bob, carol, talk, secret, post, start }
}

const titlesOf = (list: unknown) =>
	Array.isArray(list)
		? list.map((item: unknown) =>
				typeof item === 'object' && item !== null && 'title' in item ? item.title : null,
			)
		: []

describe('the recap card', () => {
	it('shows what others wrote during the absence and nothing older, hidden or read', async () => {
		const { core, bob, admin, carol, talk, secret, post, start } = await boot()
		// Bob's thread exists before he leaves; so does an old one with many replies.
		const bobs = await start(bob, talk.id, 'Bobs Topic')
		const old = await start(admin, talk.id, 'Old Hit')
		// Unread markers start at a member's first look at a list.
		await core.listRecentThreads(await carol.who())
		for (const by of [admin, carol, admin, carol]) {
			// oxlint-disable-next-line no-await-in-loop -- floors are written in order.
			await post(by, old.id, 'old words')
		}
		await bob.api.post(`${EXT}/touch`, {})

		await post(admin, bobs.id, 'Admin **replied** while you slept')
		await post(admin, bobs.id, 'and again')
		const news = await start(admin, talk.id, 'Hot News')
		await post(carol, news.id, 'one')
		await post(admin, news.id, 'two')
		const hidden = await start(admin, secret.id, 'Classified')
		await post(admin, hidden.id, 'do not leak')

		// Back the next day: too soon for a card.
		expect((await at(1, () => bob.api.post(`${EXT}/touch`, {}))).body).toEqual({ opened: false })
		// Four days after that he has been away for long, but nothing happened in those days.
		expect((await at(5, () => bob.api.post(`${EXT}/touch`, {}))).body).toEqual({ opened: false })
		expect((await bob.api.get(`${EXT}/recap`)).body.awaySince).toBeNull()

		// Carol was last seen before all of it.
		await at(-4, () => carol.api.post(`${EXT}/touch`, {}))
		expect((await carol.api.post(`${EXT}/touch`, {})).body).toEqual({ opened: true })
		const recap = (await carol.api.get(`${EXT}/recap`)).body
		expect(new Set(titlesOf(recap.involved))).toEqual(new Set(['Hot News', 'Old Hit']))
		expect(titlesOf(recap.highlights)).toEqual(['Bobs Topic'])
		expect(JSON.stringify(recap)).not.toContain('Classified')
		expect(recap.highlights[0]).toMatchObject({
			newReplies: 2,
			people: 2,
			speaker: { displayName: 'Bob' },
			excerpt: '关于Bobs Topic',
		})

		// A read thread leaves the card, and closing takes the rest away.
		await carol.api.post('/ext/forum-reads/mark', { threadId: old.id })
		expect(titlesOf((await carol.api.get(`${EXT}/recap`)).body.involved)).toEqual(['Hot News'])
		await carol.api.post(`${EXT}/dismiss`, {})
		expect((await carol.api.get(`${EXT}/recap`)).body.awaySince).toBeNull()
	})

	it('goes away by itself after a day and does not come back within the cooldown', async () => {
		const { bob, admin, talk, post, start } = await boot()
		const bobs = await start(bob, talk.id, 'Bobs Topic')
		await post(admin, bobs.id, 'an answer')
		await at(-4, () => bob.api.post(`${EXT}/touch`, {}))
		expect((await bob.api.post(`${EXT}/touch`, {})).body).toEqual({ opened: true })
		expect(titlesOf((await bob.api.get(`${EXT}/recap`)).body.involved)).toEqual(['Bobs Topic'])
		// A second visit on the same day keeps it.
		await at(0.5, () => bob.api.post(`${EXT}/touch`, {}))
		expect((await at(0.5, () => bob.api.get(`${EXT}/recap`))).body.awaySince).not.toBeNull()
		expect((await at(1.1, () => bob.api.get(`${EXT}/recap`))).body.awaySince).toBeNull()
	})
})

describe('the digest mail', () => {
	it('goes only to members who stay away and missed something, less and less often', async () => {
		const { core, digest, mails, bob, admin, carol, talk, secret, post, start } = await boot()
		await core.setContactEmail(admin.id, 'admin@example.com')
		await core.setContactEmail(bob.id, 'bob@example.com')
		await core.setContactEmail(carol.id, 'carol@example.com')
		const bobs = await start(bob, talk.id, 'Bobs Topic')
		await start(admin, secret.id, 'Classified')
		await at(-1, () => bob.api.post(`${EXT}/touch`, {}))
		await at(-1, () => carol.api.post(`${EXT}/touch`, {}))
		await post(admin, bobs.id, 'an answer')
		const send = (days: number) => digest.sendDigests(Date.now() + days * DAY)

		// Everyone was here this week.
		expect((await send(1)).sent).toBe(0)
		// Bob has an answer waiting; one quiet highlight is not enough for Carol.
		await at(6, () => admin.api.post(`${EXT}/touch`, {}))
		expect(await send(6.5)).toEqual({ sent: 1, skipped: 2 })
		expect(mails).toHaveLength(1)
		expect(mails[0]).toMatchObject({
			to: 'bob@example.com',
			subject: '「Bobs Topic」有 1 条新回复',
		})
		expect(mails[0]?.text).toContain(`https://forum.example/t/${bobs.ref}/2`)
		expect(mails[0]?.text).toContain('Admin：an answer')
		expect(mails[0]?.text).not.toContain('Classified')

		// Nothing new since that mail: silence, however long it takes.
		expect((await send(40)).sent).toBe(0)

		// Switched off stays off.
		await bob.api.post(`${EXT}/set-preferences`, { weeklyEnabled: false })
		expect((await send(6.5)).sent).toBe(0)
	})

	it('mails each member once when two runs overlap', async () => {
		const { core, digest, mails, bob, admin, talk, post, start } = await boot()
		await core.setContactEmail(bob.id, 'bob@example.com')
		const bobs = await start(bob, talk.id, 'Bobs Topic')
		await post(admin, bobs.id, 'an answer')
		await at(-10, () => bob.api.post(`${EXT}/touch`, {}))
		await Promise.all([digest.sendDigests(), digest.sendDigests()])
		expect(mails).toHaveLength(1)
	})
})
