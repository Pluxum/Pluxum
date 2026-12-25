import {
	type Authentication,
	type ForumAuth,
	ForumApiPlugin,
	CORE_MIGRATIONS_DIR,
	ForumCorePlugin,
} from '@pluxum/core'
import type {
	MetaDto,
	ModerationLogPageDto,
	ModerationQueuePageDto,
	ModerationReportDto,
	UserProfileDto,
} from '@pluxum/domain'
import { createForumTestClient as client, createTestRuntime } from '@pluxum/runtime/testing'
import { definePlugin } from '@pluxum/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
	ForumModerationPlugin,
	MODERATION_EXT_ID,
	MODERATION_MIGRATIONS_DIR,
	type ModerationLogsResult,
} from '../src/index.ts'

const MISSING_ID = '00000000-0000-4000-8000-000000000000'

function makeFakeAuth(revokedUsers: string[]) {
	return class FakeAuth extends definePlugin({ id: 'auth', provides: 'auth' }) {
		override setup(): ForumAuth {
			const fake = {
				authenticate: (request: Request): Promise<Authentication> => {
					const user = request.headers.get('x-test-user')
					return Promise.resolve(
						user === null ? { status: 'guest' } : { status: 'authenticated', userId: user },
					)
				},
				allowsOrigin: () => true,
				loginAvailable: () => false,
				providerLabel: () => null,
				providerLabelI18n: () => undefined,
				passwordLoginAvailable: () => false,
				revokeUserSessions: (userId: string): Promise<number> => {
					revokedUsers.push(userId)
					return Promise.resolve(2)
				},
			}
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only what these routes call
			return fake as unknown as ForumAuth
		}
	}
}

async function setUp(blockedWords: string[] = []) {
	const revokedUsers: string[] = []
	const harness = await createTestRuntime()
	harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
	harness.register(makeFakeAuth(revokedUsers))
	harness.register(ForumApiPlugin)
	harness.register(ForumModerationPlugin, {
		migrations: MODERATION_MIGRATIONS_DIR,
		...(blockedWords.length > 0 ? { initialConfig: { blockedWords } } : {}),
	})
	await harness.runtime.startAll()

	const core = harness.runtime.getService('forum')
	if (!core) throw new Error('the forum service is not active')

	const adminUser = (
		await core.ensureUser({ subject: 'test:admin', displayName: 'Admin' })
	).unwrap()
	;(await core.grantRole(adminUser.id, 'admin')).unwrap()
	const modUser = (
		await core.ensureUser({ subject: 'test:mod', displayName: 'Moderator' })
	).unwrap()
	;(await core.grantRole(modUser.id, 'moderator')).unwrap()
	const aliceUser = (
		await core.ensureUser({ subject: 'test:alice', displayName: 'Alice' })
	).unwrap()
	const bobUser = (await core.ensureUser({ subject: 'test:bob', displayName: 'Bob' })).unwrap()

	const admin = await core.principalOf(adminUser.id)
	const mod = await core.principalOf(modUser.id)
	const alice = await core.principalOf(aliceUser.id)
	const bob = await core.principalOf(bobUser.id)

	const category = (
		await core.createCategory(admin, { name: '综合讨论', slug: 'general' })
	).unwrap()
	const thread = (
		await core.createThread(alice, {
			categoryId: category.id,
			title: '论坛讨论帖',
			body: '欢迎交流',
		})
	).unwrap()
	const reply = (
		await core.createPost(bob, { threadId: thread.id, body: '这是一条待审核的回复' })
	).unwrap()

	return {
		harness,
		core,
		revokedUsers,
		adminUser,
		modUser,
		aliceUser,
		bobUser,
		admin,
		mod,
		alice,
		bob,
		category,
		thread,
		reply,
		[Symbol.asyncDispose]: () => harness.close(),
	}
}

afterEach(() => {
	vi.useRealTimers()
})

describe('ForumModerationPlugin', () => {
	it('submits reports, prevents duplicate open reports on the same target, and lists queue', async () => {
		await using env = await setUp()
		const { harness, aliceUser, bobUser, modUser, thread, reply } = env

		// Guests cannot submit reports
		expect(
			(
				await client(harness).post(`/ext/${MODERATION_EXT_ID}/report`, {
					postId: reply.id,
					reason: '垃圾信息',
				})
			).status,
		).toBe(401)

		// Missing post returns 404; blank reason returns 422
		expect(
			(
				await client(harness, aliceUser.id).post(`/ext/${MODERATION_EXT_ID}/report`, {
					postId: MISSING_ID,
					reason: '不存在的帖子',
				})
			).status,
		).toBe(404)
		expect(
			(
				await client(harness, aliceUser.id).post(`/ext/${MODERATION_EXT_ID}/report`, {
					postId: reply.id,
					reason: '   ',
				})
			).status,
		).toBe(422)

		// Alice submits a valid report
		const created = await client(harness, aliceUser.id).post(`/ext/${MODERATION_EXT_ID}/report`, {
			postId: reply.id,
			reason: '疑似垃圾广告',
		})
		expect(created.status).toBe(200)
		expect(created.body).toMatchObject({
			targetType: 'post',
			targetId: reply.id,
			threadId: thread.id,
			postId: reply.id,
			status: 'open',
		})

		// Duplicate open report from the same reporter on the same target is rejected (409)
		const duplicate = await client(harness, aliceUser.id).post(`/ext/${MODERATION_EXT_ID}/report`, {
			postId: reply.id,
			reason: '再次重复举报',
		})
		expect(duplicate.status).toBe(409)

		// Moderator views the open queue
		const queueRes = await client(harness, modUser.id).get(
			`/ext/${MODERATION_EXT_ID}/queue?status=open`,
		)
		expect(queueRes.status).toBe(200)
		const queue: ModerationQueuePageDto = queueRes.body
		expect(queue.openCount).toBe(1)
		expect(queue.total).toBe(1)
		expect(queue.items[0]).toMatchObject({
			id: created.body.id,
			targetType: 'post',
			targetId: reply.id,
			reason: '疑似垃圾广告',
			status: 'open',
			reporter: { id: aliceUser.id, displayName: 'Alice' },
			targetAuthor: { id: bobUser.id, displayName: 'Bob' },
		})
	})

	it('resolves or dismisses reports, deletes reported posts or threads when requested, and writes logs', async () => {
		await using env = await setUp()
		const { harness, core, aliceUser, bob, modUser, category, thread, reply } = env

		// First report: dismissed without deleting
		const firstReport = await client(harness, aliceUser.id).post(
			`/ext/${MODERATION_EXT_ID}/report`,
			{
				postId: reply.id,
				reason: '误报测试',
			},
		)
		expect(firstReport.status).toBe(200)

		const dismissed = await client(harness, modUser.id).post(`/ext/${MODERATION_EXT_ID}/resolve`, {
			reportId: firstReport.body.id,
			decision: 'dismissed',
			note: '内容正常，无需处理',
		})
		expect(dismissed.status).toBe(200)
		const dismissedDto: ModerationReportDto = dismissed.body
		expect(dismissedDto.status).toBe('dismissed')
		expect(dismissedDto.resolutionNote).toBe('内容正常，无需处理')
		expect(dismissedDto.resolvedBy?.id).toBe(modUser.id)

		// Once dismissed, Alice can report the post again, and moderator resolves + deletes target
		const secondReport = await client(harness, aliceUser.id).post(
			`/ext/${MODERATION_EXT_ID}/report`,
			{
				postId: reply.id,
				reason: '修改后包含违规内容',
			},
		)
		expect(secondReport.status).toBe(200)

		const resolved = await client(harness, modUser.id).post(`/ext/${MODERATION_EXT_ID}/resolve`, {
			reportId: secondReport.body.id,
			decision: 'resolved',
			deleteTarget: true,
			note: '已删除违规回复',
		})
		expect(resolved.status).toBe(200)
		expect(resolved.body.status).toBe('resolved')

		// Reply is now soft-deleted
		expect((await core.locatePost(bob, reply.id)).isErr()).toBe(true)

		// Thread-level report resolved with deleteTarget deletes the whole thread
		const spamThread = (
			await core.createThread(bob, {
				categoryId: category.id,
				title: '违规主题',
				body: '主楼内容',
			})
		).unwrap()
		const spamDetail = (await core.getThread(bob, spamThread.id)).unwrap()
		const openingPost = spamDetail.posts.items[0]
		if (!openingPost) throw new Error('Expected opening post')

		const threadReport = await client(harness, aliceUser.id).post(
			`/ext/${MODERATION_EXT_ID}/report`,
			{
				postId: openingPost.id,
				targetType: 'thread',
				reason: '整帖违规',
			},
		)
		expect(threadReport.status).toBe(200)
		expect(threadReport.body.targetType).toBe('thread')
		expect(threadReport.body.targetId).toBe(spamThread.id)

		// Deleting a whole thread has to be asked for; refused, the report stays open
		const unconfirmed = await client(harness, modUser.id).post(
			`/ext/${MODERATION_EXT_ID}/resolve`,
			{ reportId: threadReport.body.id, decision: 'resolved', deleteTarget: true },
		)
		expect(unconfirmed.status).toBe(409)
		expect((await client(harness).get(`/threads/${spamThread.id}`)).status).toBe(200)

		const resolvedThread = await client(harness, modUser.id).post(
			`/ext/${MODERATION_EXT_ID}/resolve`,
			{
				reportId: threadReport.body.id,
				decision: 'resolved',
				deleteTarget: true,
				deleteThread: true,
			},
		)
		expect(resolvedThread.status).toBe(200)
		expect((await client(harness).get(`/threads/${spamThread.id}`)).status).toBe(404)
		expect((await client(harness).get(`/threads/${thread.id}`)).status).toBe(200)

		// Audit logs capture report creation, dismissal and deletion resolutions
		const logsRes = await client(harness, modUser.id).get(`/ext/${MODERATION_EXT_ID}/logs`)
		expect(logsRes.status).toBe(200)
		const logs: ModerationLogPageDto = logsRes.body
		expect(logs.total).toBe(6)
		expect(logs.items.map((item) => item.action)).toEqual(
			expect.arrayContaining(['report.created', 'report.dismissed', 'report.resolved_deleted']),
		)
	})

	it('bans users (denying writes, revoking sessions, attaching user.ext, preloading on restart) and restores writes on unban', async () => {
		await using env = await setUp()
		const { harness, core, revokedUsers, adminUser, modUser, bobUser, bob, category, thread } = env

		// Staff cannot ban themselves or admins
		expect(
			(
				await client(harness, modUser.id).post(`/ext/${MODERATION_EXT_ID}/ban`, {
					userId: modUser.id,
					reason: '自封测试',
				})
			).status,
		).toBe(403)
		expect(
			(
				await client(harness, modUser.id).post(`/ext/${MODERATION_EXT_ID}/ban`, {
					userId: adminUser.id,
					reason: '封禁管理员测试',
				})
			).status,
		).toBe(403)

		// Moderator bans Bob
		const banRes = await client(harness, modUser.id).post(`/ext/${MODERATION_EXT_ID}/ban`, {
			userId: bobUser.id,
			reason: '恶意刷屏',
		})
		expect(banRes.status).toBe(200)
		expect(banRes.body).toEqual({
			userId: bobUser.id,
			banned: true,
			reason: '恶意刷屏',
			expiresAt: null,
			revokedSessions: 2,
		})
		expect(revokedUsers).toEqual([bobUser.id])
		expect(await core.signInRefusal(bobUser.id)).toMatchObject({ key: 'ban.cannot_sign_in' })
		expect(await core.signInRefusal(modUser.id)).toBeNull()

		// The reason is for Bob and moderators only
		const publicProfile: UserProfileDto = (await client(harness).get(`/users/${bobUser.id}`)).body
		expect(publicProfile.ext[MODERATION_EXT_ID]).toEqual({ banned: true, expiresAt: null })

		// User profile exposes `ext['forum-moderation']` while banned
		const bannedProfileRes = await client(harness, modUser.id).get(`/users/${bobUser.id}`)
		expect(bannedProfileRes.status).toBe(200)
		const bannedProfile: UserProfileDto = bannedProfileRes.body
		expect(bannedProfile.ext[MODERATION_EXT_ID]).toEqual({
			banned: true,
			reason: '恶意刷屏',
			expiresAt: null,
		})

		// Write permissions and API writes are denied while reads remain allowed
		expect(core.can(bob, 'thread.view', { categoryId: category.id, threadId: thread.id })).toBe(
			true,
		)
		expect(core.can(bob, 'thread.create', { categoryId: category.id })).toBe(false)
		expect(core.can(bob, 'thread.edit.own', { categoryId: category.id })).toBe(false)
		expect(core.can(bob, 'thread.delete.own', { categoryId: category.id })).toBe(false)
		expect(core.can(bob, 'post.create', { categoryId: category.id, threadId: thread.id })).toBe(
			false,
		)
		expect(core.can(bob, 'post.edit.own', { categoryId: category.id })).toBe(false)
		expect(core.can(bob, 'post.delete.own', { categoryId: category.id })).toBe(false)
		expect(core.can(bob, 'post.react', { categoryId: category.id, threadId: thread.id })).toBe(
			false,
		)
		expect(core.can(bob, 'user.edit', { userId: bobUser.id })).toBe(false)
		expect(core.can(bob, 'user.edit.own')).toBe(false)

		const disposeWriteNodes = core.registerPermissions({
			id: 'test-writes',
			label: 'Test Writes',
			nodes: [
				{ node: 'attachments.upload', label: 'Upload', default: 'member' },
				{ node: 'polls.create', label: 'Create Poll', default: 'member', contextual: true },
				{ node: 'polls.vote', label: 'Vote', default: 'member', contextual: true },
				{ node: 'collections.create', label: 'Create Collection', default: 'member' },
				{ node: 'messages.send', label: 'Send Message', default: 'member' },
			],
		})
		expect(core.can(bob, 'attachments.upload')).toBe(false)
		expect(core.can(bob, 'polls.create', { categoryId: category.id })).toBe(false)
		expect(core.can(bob, 'polls.vote', { categoryId: category.id })).toBe(false)
		expect(core.can(bob, 'collections.create')).toBe(false)
		expect(core.can(bob, 'messages.send')).toBe(false)

		expect(
			(
				await client(harness, bobUser.id).post(`/threads/${thread.id}/posts`, {
					body: '被封禁后回复',
				})
			).status,
		).toBe(403)
		expect(
			(await client(harness, bobUser.id).patch(`/users/${bobUser.id}`, { displayName: 'NewBob' }))
				.status,
		).toBe(403)
		expect((await client(harness, bobUser.id).get(`/threads/${thread.id}`)).status).toBe(200)

		// Stopping withdraws slots, policy, hooks and ext actions; restarting preloads active bans
		await harness.runtime.stop('moderation')
		const stoppedMeta: MetaDto = (await client(harness).get('/meta')).body
		expect(stoppedMeta.uiSlots.some((slot) => slot.extId === MODERATION_EXT_ID)).toBe(false)
		expect(stoppedMeta.extensions).not.toContain(MODERATION_EXT_ID)
		expect(core.can(bob, 'post.create', { categoryId: category.id, threadId: thread.id })).toBe(
			true,
		)
		expect((await client(harness, modUser.id).get(`/ext/${MODERATION_EXT_ID}/queue`)).status).toBe(
			404,
		)

		await harness.runtime.start('moderation')
		const restartedMeta: MetaDto = (await client(harness).get('/meta')).body
		expect(restartedMeta.extensions).toContain(MODERATION_EXT_ID)
		expect(restartedMeta.uiSlots).toEqual(
			expect.arrayContaining([
				{ slot: 'post.actions', extId: MODERATION_EXT_ID },
				{ slot: 'user.profile.tabs', extId: MODERATION_EXT_ID },
				{ slot: 'user.manage', extId: MODERATION_EXT_ID },
			]),
		)
		// Active ban was preloaded from the database at setup()
		expect(
			(
				await client(harness, bobUser.id).post(`/threads/${thread.id}/posts`, {
					body: '重启后仍被封',
				})
			).status,
		).toBe(403)

		// Unbanning Bob restores write permissions and clears `user.ext`
		const unbanRes = await client(harness, modUser.id).post(`/ext/${MODERATION_EXT_ID}/unban`, {
			userId: bobUser.id,
			reason: '申诉通过',
		})
		expect(unbanRes.status).toBe(200)
		expect(unbanRes.body).toEqual({ userId: bobUser.id, banned: false })

		const restoredPost = await client(harness, bobUser.id).post(`/threads/${thread.id}/posts`, {
			body: '解封后正常发言',
		})
		expect(restoredPost.status).toBe(201)
		const bobUnbanned = await core.principalOf(bobUser.id)
		expect(core.can(bobUnbanned, 'post.edit.own', { categoryId: category.id })).toBe(true)
		expect(core.can(bobUnbanned, 'attachments.upload')).toBe(true)
		expect(core.can(bobUnbanned, 'messages.send')).toBe(true)
		disposeWriteNodes()

		const unbannedProfile: UserProfileDto = (await client(harness).get(`/users/${bobUser.id}`)).body
		expect(unbannedProfile.ext[MODERATION_EXT_ID]).toBeUndefined()
	})

	it('shows what was reported, settles each report once, and can reopen it', async () => {
		await using env = await setUp()
		const { harness, core, aliceUser, adminUser, modUser, bob, category } = env
		const asMod = client(harness, modUser.id)

		const spam = (
			await core.createThread(bob, { categoryId: category.id, title: '广告', body: '**买**这个' })
		).unwrap()
		const opening = (await core.getThread(bob, spam.id)).unwrap().posts.items[0]
		if (!opening) throw new Error('Expected opening post')
		;(await core.createPost(bob, { threadId: spam.id, body: '顶一下' })).unwrap()

		const report = async (userId: string) => {
			const created = await client(harness, userId).post(`/ext/${MODERATION_EXT_ID}/report`, {
				postId: opening.id,
				reason: '广告',
			})
			expect(created.status).toBe(200)
			return String(created.body.id)
		}
		const first = await report(aliceUser.id)
		const second = await report(adminUser.id)

		const queue = await asMod.get(`/ext/${MODERATION_EXT_ID}/queue`)
		expect(queue.body.items[0].target).toEqual({
			title: '广告',
			excerpt: '买 这个',
			floor: 1,
			opening: true,
			replyCount: 1,
			otherOpenReports: 1,
		})

		// One report on its own reads as it does in the queue, for staff only
		const single = `/ext/${MODERATION_EXT_ID}/get?reportId=`
		const listed = queue.body.items.find((item: { id: string }) => item.id === first)
		expect((await asMod.get(`${single}${first}`)).body).toEqual(listed)
		expect((await asMod.get(`${single}${opening.id}`)).status).toBe(404)
		expect((await client(harness, aliceUser.id).get(`${single}${first}`)).status).toBe(403)

		// A report on the opening post takes the thread with it, so that must be said
		const resolve = (reportId: string, extra: Record<string, unknown>) =>
			asMod.post(`/ext/${MODERATION_EXT_ID}/resolve`, { reportId, ...extra })
		const refused = await resolve(first, { decision: 'resolved', deleteTarget: true })
		expect(refused.status).toBe(409)
		expect((await asMod.get(`/ext/${MODERATION_EXT_ID}/queue`)).body.openCount).toBe(2)

		expect((await resolve(first, { decision: 'dismissed' })).status).toBe(200)
		// A stale page cannot overrule it
		const stale = await resolve(first, {
			decision: 'resolved',
			deleteTarget: true,
			deleteThread: true,
		})
		expect(stale.status).toBe(409)
		expect((await core.locatePost(bob, opening.id)).isOk()).toBe(true)

		const reopened = await asMod.post(`/ext/${MODERATION_EXT_ID}/reopen`, { reportId: first })
		expect(reopened.body).toMatchObject({ status: 'open', resolvedBy: null })

		// Deleting the target closes every open report about it
		const removed = await resolve(first, {
			decision: 'resolved',
			deleteTarget: true,
			deleteThread: true,
		})
		expect(removed.status).toBe(200)
		const after = await asMod.get(`/ext/${MODERATION_EXT_ID}/queue?status=all`)
		expect(after.body.openCount).toBe(0)
		expect(after.body.items.find((item: { id: string }) => item.id === second)).toMatchObject({
			status: 'resolved',
		})

		const kept = (
			await core.createThread(bob, { categoryId: category.id, title: '保留的主题', body: '正文' })
		).unwrap()
		const reply = (await core.createPost(bob, { threadId: kept.id, body: '违规回复' })).unwrap()
		const third = await client(harness, aliceUser.id).post(`/ext/${MODERATION_EXT_ID}/report`, {
			postId: reply.id,
			reason: '违规',
		})
		// `deleteThread` never widens the deletion of a reply
		expect(
			(
				await resolve(String(third.body.id), {
					decision: 'resolved',
					deleteTarget: true,
					deleteThread: true,
				})
			).status,
		).toBe(200)
		expect((await client(harness).get(`/threads/${kept.id}`)).status).toBe(200)

		const logs: ModerationLogPageDto = (await asMod.get(`/ext/${MODERATION_EXT_ID}/logs`)).body
		expect(logs.items[0]).toMatchObject({
			targetTitle: '保留的主题',
			targetPath: `/t/${kept.id}/${reply.id}`,
		})
	})

	it('holds a bot to its owner’s ban and lets a ban be changed by those who may ban', async () => {
		await using env = await setUp()
		const { harness, core, adminUser, modUser, aliceUser, bobUser, category, thread } = env
		const bot = (await core.ensureUser({ subject: 'test:bot', displayName: 'Bot' })).unwrap()
		core.registerAccountOwners({
			id: 'test-bots',
			ownerOf: (userId) => (userId === bot.id ? bobUser.id : null),
		})

		const canBan = async (actor: string, userId: string) =>
			(await client(harness, actor).get(`/ext/${MODERATION_EXT_ID}/can-ban?userId=${userId}`)).body
		expect(await canBan(modUser.id, bobUser.id)).toEqual({ canBan: true })
		expect(await canBan(modUser.id, adminUser.id)).toEqual({ canBan: false })
		expect(await canBan(aliceUser.id, bobUser.id)).toEqual({ canBan: false })

		const ban = (body: Record<string, unknown>) =>
			client(harness, modUser.id).post(`/ext/${MODERATION_EXT_ID}/ban`, {
				userId: bobUser.id,
				...body,
			})
		expect((await ban({ reason: '刷屏', durationHours: 1 })).status).toBe(200)
		const botPrincipal = await core.principalOf(bot.id)
		expect(
			core.can(botPrincipal, 'post.create', { categoryId: category.id, threadId: thread.id }),
		).toBe(false)

		expect((await ban({ reason: '屡犯' })).body).toMatchObject({ reason: '屡犯', expiresAt: null })
		const logs: ModerationLogPageDto = (
			await client(harness, modUser.id).get(`/ext/${MODERATION_EXT_ID}/logs`)
		).body
		expect(logs.items.map((item) => item.action)).toEqual(['user.ban_updated', 'user.banned'])
	})

	it('automatically lifts temporary bans once expiresAt has passed', async () => {
		vi.useFakeTimers({ toFake: ['Date'] })
		await using env = await setUp()
		const { harness, core, modUser, bobUser, bob, category, thread } = env

		const banRes = await client(harness, modUser.id).post(`/ext/${MODERATION_EXT_ID}/ban`, {
			userId: bobUser.id,
			reason: '短暂冷却',
			durationHours: 1,
		})
		expect(banRes.status).toBe(200)
		expect(banRes.body.expiresAt).toEqual(expect.any(String))
		expect(core.can(bob, 'post.create', { categoryId: category.id, threadId: thread.id })).toBe(
			false,
		)

		vi.setSystemTime(Date.now() + 3_700_000)

		expect(core.can(bob, 'post.create', { categoryId: category.id, threadId: thread.id })).toBe(
			true,
		)
		const replyRes = await client(harness, bobUser.id).post(`/threads/${thread.id}/posts`, {
			body: '冷却期结束后恢复发言',
		})
		expect(replyRes.status).toBe(201)

		const profile: UserProfileDto = (await client(harness).get(`/users/${bobUser.id}`)).body
		expect(profile.ext[MODERATION_EXT_ID]).toBeUndefined()
	})

	it('rejects blocked words in thread titles and post bodies via beforeWrite hook', async () => {
		await using env = await setUp(['违禁外链', 'SpamCasino'])
		const { harness, aliceUser, category, thread, reply, bobUser } = env

		// Blocked word in thread title
		const badTitle = await client(harness, aliceUser.id).post('/threads', {
			categoryId: category.id,
			title: '推荐一个违禁外链网站',
			body: '正文没有问题',
		})
		expect(badTitle.status).toBe(422)
		expect(badTitle.body.error.code).toBe('invalid')

		// Blocked word in reply body (case-insensitive + NFKC)
		const badReply = await client(harness, aliceUser.id).post(`/threads/${thread.id}/posts`, {
			body: 'Visit ｓｐａｍｃａｓｉｎｏ now!',
		})
		expect(badReply.status).toBe(422)
		expect(badReply.body.error.code).toBe('invalid')

		// Blocked word when editing an existing post
		const badEdit = await client(harness, bobUser.id).patch(`/posts/${reply.id}`, {
			body: '编辑加入违禁外链内容',
		})
		expect(badEdit.status).toBe(422)

		// Clean post succeeds
		const cleanReply = await client(harness, aliceUser.id).post(`/threads/${thread.id}/posts`, {
			body: '完全合规的技术讨论内容',
		})
		expect(cleanReply.status).toBe(201)

		// Updated blocked word list takes effect immediately
		await harness.runtime.updateConfig('moderation', { blockedWords: ['新增违禁词'] })
		const updatedReject = await client(harness, aliceUser.id).post(`/threads/${thread.id}/posts`, {
			body: '这里包含新增违禁词',
		})
		expect(updatedReject.status).toBe(422)
	})

	it('rejects non-staff members with 403 and guests with 401 on staff moderation endpoints', async () => {
		await using env = await setUp()
		const { harness, aliceUser, bobUser } = env
		const asAlice = client(harness, aliceUser.id)
		const asGuest = client(harness)

		expect((await asGuest.get(`/ext/${MODERATION_EXT_ID}/queue`)).status).toBe(401)
		expect((await asAlice.get(`/ext/${MODERATION_EXT_ID}/queue`)).status).toBe(403)
		expect(
			(
				await asAlice.post(`/ext/${MODERATION_EXT_ID}/resolve`, {
					reportId: MISSING_ID,
					decision: 'dismissed',
				})
			).status,
		).toBe(403)
		expect(
			(
				await asAlice.post(`/ext/${MODERATION_EXT_ID}/ban`, {
					userId: bobUser.id,
					reason: '越权封禁',
				})
			).status,
		).toBe(403)
		expect(
			(await asAlice.post(`/ext/${MODERATION_EXT_ID}/unban`, { userId: bobUser.id })).status,
		).toBe(403)
		expect((await asAlice.get(`/ext/${MODERATION_EXT_ID}/logs`)).status).toBe(403)
	})

	it('records external moderation log entries such as anonymous identity reveals', async () => {
		await using env = await setUp()
		const { harness, core, modUser, thread } = env

		await core.recordModerationLog({
			actorId: modUser.id,
			action: 'anonymous.revealed',
			targetType: 'thread',
			targetId: thread.id,
		})

		const res = await client(harness, modUser.id).get(`/ext/${MODERATION_EXT_ID}/logs`)
		expect(res.status).toBe(200)
		const logs: ModerationLogsResult = res.body
		const entry = logs.items.find((item) => item.action === 'anonymous.revealed')
		expect(entry).toBeDefined()
		expect(entry?.actor.id).toBe(modUser.id)
		expect(entry?.targetType).toBe('thread')
		expect(entry?.targetId).toBe(thread.id)
		expect(entry?.targetTitle).toBe(thread.title)
		expect(entry?.targetPath).toBe(`/t/${thread.id}`)
	})

	it('accepts private message reports from conversation members only and shows only the single reported message', async () => {
		await using env = await setUp()
		const { harness, core, aliceUser, bobUser, modUser } = env
		const dmId = '11111111-1111-4111-8111-111111111111'
		const members = new Set([aliceUser.id, bobUser.id])
		const unregister = core.registerMessageLookup(async (principal, messageId) => {
			if (messageId !== dmId || principal.userId === null || !members.has(principal.userId)) {
				return null
			}
			return { id: dmId, authorId: bobUser.id, body: '仅被举报的这一条私信内容' }
		})

		try {
			// Non-member (even a moderator) cannot report a message they do not belong to.
			expect(
				(
					await client(harness, modUser.id).post(`/ext/${MODERATION_EXT_ID}/report`, {
						targetType: 'message',
						targetId: dmId,
						reason: '非成员越权举报',
					})
				).status,
			).toBe(404)

			// Sender cannot report their own message.
			const selfReport = await client(harness, bobUser.id).post(
				`/ext/${MODERATION_EXT_ID}/report`,
				{
					targetType: 'message',
					targetId: dmId,
					reason: '自举',
				},
			)
			expect(selfReport.status).toBe(422)
			expect(selfReport.body.error.key).toBe('report.self')

			// Recipient (conversation member) can report the received message.
			const created = await client(harness, aliceUser.id).post(`/ext/${MODERATION_EXT_ID}/report`, {
				targetType: 'message',
				targetId: dmId,
				reason: '私信骚扰',
			})
			expect(created.status).toBe(200)
			expect(created.body).toMatchObject({
				targetType: 'message',
				targetId: dmId,
				threadId: null,
				postId: null,
				status: 'open',
			})

			// Duplicate open report on the same message is rejected.
			expect(
				(
					await client(harness, aliceUser.id).post(`/ext/${MODERATION_EXT_ID}/report`, {
						targetType: 'message',
						targetId: dmId,
						reason: '重复举报',
					})
				).status,
			).toBe(409)

			// Moderator queue exposes only that single message excerpt and its sender, with no thread/conversation link.
			const queueRes = await client(harness, modUser.id).get(
				`/ext/${MODERATION_EXT_ID}/queue?status=open`,
			)
			expect(queueRes.status).toBe(200)
			const item = queueRes.body.items[0]
			expect(item).toMatchObject({
				id: created.body.id,
				targetType: 'message',
				targetId: dmId,
				threadId: null,
				postId: null,
				reason: '私信骚扰',
				reporter: { id: aliceUser.id },
				targetAuthor: { id: bobUser.id },
				target: {
					title: null,
					excerpt: '仅被举报的这一条私信内容',
					floor: null,
					opening: false,
					replyCount: 0,
				},
			})

			// Deleting private messages via moderation queue is refused and leaves the report open.
			const badResolve = await client(harness, modUser.id).post(
				`/ext/${MODERATION_EXT_ID}/resolve`,
				{
					reportId: created.body.id,
					decision: 'resolved',
					deleteTarget: true,
				},
			)
			expect(badResolve.status).toBe(422)
			expect(badResolve.body.error.key).toBe('report.undeletable')

			// Resolving without deleteTarget succeeds and writes a moderation log without leaking links.
			const resolved = await client(harness, modUser.id).post(`/ext/${MODERATION_EXT_ID}/resolve`, {
				reportId: created.body.id,
				decision: 'resolved',
				note: '已警告发送者',
			})
			expect(resolved.status).toBe(200)
			expect(resolved.body.status).toBe('resolved')

			const logsRes = await client(harness, modUser.id).get(`/ext/${MODERATION_EXT_ID}/logs`)
			const resolvedLog = logsRes.body.items.find(
				(entry: { action: string; targetType: string }) =>
					entry.action === 'report.resolved' && entry.targetType === 'message',
			)
			expect(resolvedLog).toMatchObject({
				targetType: 'message',
				targetId: dmId,
				targetTitle: null,
				targetPath: null,
				detail: '已警告发送者',
			})
		} finally {
			unregister()
		}
	})
})
