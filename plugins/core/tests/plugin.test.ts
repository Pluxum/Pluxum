import {
	ForumCorePlugin,
	trimmedDailyAverage,
	type ActivityQuery,
	type ForumResult,
	type PostAfterWriteEvent,
	type SearchProviderQuery,
} from '@pluxum/core'
import { GUEST, sniffRasterImage, type ForumNotification, type Principal } from '@pluxum/domain'
import { createTestRuntime, type TestRuntimeHarness } from '@pluxum/runtime/testing'
import { definePlugin, PLUGIN_SPEC, type PluxumPluginClass } from '@pluxum/sdk'
import { eq } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { users } from '../src/database.ts'
import { registerCore } from './core'

const MISSING_ID = '00000000-0000-4000-8000-000000000000'

/** Lets the clock move on, so what follows is strictly later than what came before. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 5))

async function startCore(extra: PluxumPluginClass[] = []) {
	const harness = await createTestRuntime()
	const running = registerCore(harness)
	for (const plugin of extra) harness.register(plugin)
	await harness.runtime.startAll()
	const restart = async (): Promise<ForumCorePlugin> => {
		await harness.runtime.reload('core')
		return running()
	}
	return { harness, core: running(), restart, [Symbol.asyncDispose]: () => harness.close() }
}

async function expectStartFail(
	harness: TestRuntimeHarness,
	plugin: PluxumPluginClass,
): Promise<void> {
	harness.register(plugin)
	const id = plugin[PLUGIN_SPEC].id
	await harness.runtime.start(id)
	const state = harness.runtime.getState(id)
	expect(state?.status).toBe('failed')
	expect(state?.error).toBeInstanceOf(Error)
}

/** The failure code of an operation, or undefined when it succeeded. */
async function codeOf(pending: Promise<ForumResult<unknown>>) {
	const result = await pending
	return result.isErr() ? result.error.code : undefined
}

async function signUp(core: ForumCorePlugin, name: string): Promise<Principal> {
	const user = (await core.ensureUser({ subject: `test:${name}`, displayName: name })).unwrap()
	return core.principalOf(user.id)
}

type Threshold = 'guest' | 'member' | 'moderator' | 'admin'
const THRESHOLDS: readonly Threshold[] = ['guest', 'member', 'moderator', 'admin']
const THRESHOLD_NODES = {
	view: 'category.view',
	post: 'thread.create',
	reply: 'post.create',
} as const

/**
 * Restricts a category using Tier-2 per-category grants: denies roles below `threshold`
 * and explicitly grants the threshold role when it must override `member`.
 */
async function restrict(
	core: ForumCorePlugin,
	admin: Principal,
	categoryId: string,
	access: Partial<Record<keyof typeof THRESHOLD_NODES, Threshold>>,
) {
	const kinds = (['view', 'post', 'reply'] as const).filter((what) => access[what] !== undefined)
	const items = kinds.flatMap((what) => {
		const threshold = access[what] ?? 'guest'
		const valueFor = (roleId: Threshold): boolean | null => {
			if (threshold === 'guest') return null
			if (threshold === 'member') return what === 'view' && roleId === 'guest' ? false : null
			if (threshold === 'moderator') {
				if (roleId === 'guest') return what === 'view' ? false : null
				if (roleId === 'member') return false
				if (roleId === 'moderator') return true
				return null
			}
			if (roleId === 'guest') return what === 'view' ? false : null
			if (roleId === 'member') return false
			if (roleId === 'admin') return true
			return null
		}
		return THRESHOLDS.map((roleId) => ({
			roleId,
			change: {
				node: THRESHOLD_NODES[what],
				categoryId,
				value: valueFor(roleId),
			},
		}))
	})
	;(await core.setRoleGrantsBatch(admin, items)).unwrap()
}

/** An admin, two members and one category to post in. */
async function seed(core: ForumCorePlugin) {
	const adminUser = (
		await core.ensureUser({ subject: 'test:admin', displayName: 'Admin' })
	).unwrap()
	;(await core.grantRole(adminUser.id, 'admin')).unwrap()
	const admin = await core.principalOf(adminUser.id)
	const alice = await signUp(core, 'Alice')
	const bob = await signUp(core, 'Bob')
	const category = (
		await core.createCategory(admin, { name: 'General', description: 'Anything goes' })
	).unwrap()
	return { admin, alice, bob, category }
}

/** A renderer with a bug: it throws for every post. */
class BrokenRendererPlugin extends definePlugin({ id: 'test-broken-renderer', inject: ['forum'] }) {
	override setup(): void {
		this.ctx.onDispose(
			this.forum.registerContentRenderer({
				id: 'test.broken',
				format: 'markdown',
				render: () => {
					throw new Error('renderer bug')
				},
			}),
		)
	}
}

/** Passes the source through as HTML, so tests can feed the core's filter directly. */
class RawHtmlPlugin extends definePlugin({ id: 'test-raw-html', inject: ['forum'] }) {
	override setup(): void {
		this.ctx.onDispose(
			this.forum.registerContentRenderer({
				id: 'test.raw',
				format: 'markdown',
				render: (source) => source,
			}),
		)
	}
}

/** Post IDs of every batch the badge extension was asked for, to prove one call per page. */
const badgeBatches: string[][] = []

/** Tags every post with who is looking and fills a slot, to observe the extension registries. */
class BadgePlugin extends definePlugin({ id: 'test-badge', inject: ['forum'] }) {
	override setup(): void {
		this.ctx.onDispose(
			this.forum.registerEntityExtension({
				id: 'test.badge',
				entity: 'post',
				load: (ids, viewer) => {
					badgeBatches.push([...ids])
					return Promise.resolve(new Map(ids.map((id) => [id, { seenBy: viewer.userId }])))
				},
			}),
		)
		this.ctx.onDispose(
			this.forum.registerUiSlots({ id: 'test.badge', slots: ['post.footer', 'post.actions'] }),
		)
	}
}

/** Two faulty extensions: one throws for posts, one never answers for threads. */
class FaultyExtensionsPlugin extends definePlugin({
	id: 'test-faulty-extensions',
	inject: ['forum'],
}) {
	override setup(): void {
		this.ctx.onDispose(
			this.forum.registerEntityExtension({
				id: 'test.throws',
				entity: 'post',
				load: () => {
					throw new Error('extension bug')
				},
			}),
		)
		this.ctx.onDispose(
			this.forum.registerEntityExtension({
				id: 'test.hangs',
				entity: 'thread',
				load: () => new Promise(() => {}),
			}),
		)
	}
}

describe('ForumCorePlugin', () => {
	it('creates accounts once per subject and resolves their roles', async () => {
		await using env = await startCore()
		const { core } = env

		const first = (await core.ensureUser({ subject: 'idp|1', displayName: ' Ada  L ' })).unwrap()
		const again = (await core.ensureUser({ subject: 'idp|1', displayName: 'Renamed' })).unwrap()
		expect(first).toEqual({ id: again.id, handle: 'ada-l', displayName: 'Ada L' })
		expect(again.displayName).toBe('Ada L')

		// A second account with the same derived handle gets a numeric suffix; pure-CJK gets u<number>.
		const duplicate = (await core.ensureUser({ subject: 'idp|2', displayName: 'Ada L' })).unwrap()
		expect(duplicate.handle).toBe('ada-l-2')
		const cjk = (await core.ensureUser({ subject: 'idp|3', displayName: '张三' })).unwrap()
		expect(cjk.handle).toBe('u3')

		expect(await core.principalOf(first.id)).toEqual({ userId: first.id, roles: ['member'] })
		;(await core.grantRole(first.id, 'moderator')).unwrap()
		;(await core.grantRole(first.id, 'moderator')).unwrap()
		expect((await core.principalOf(first.id)).roles).toEqual(['member', 'moderator'])
		const root = (await core.ensureUser({ subject: 'idp|root', displayName: 'Root' })).unwrap()
		;(await core.grantRole(root.id, 'admin')).unwrap()
		;(await core.unassignRole(await core.principalOf(root.id), first.id, 'moderator')).unwrap()
		expect((await core.principalOf(first.id)).roles).toEqual(['member'])

		expect(await core.principalOf(null)).toEqual(GUEST)
		expect(await core.principalOf(MISSING_ID)).toEqual(GUEST)
		expect(await core.principalOf('not-an-id')).toEqual(GUEST)
		expect((await core.grantRole(MISSING_ID, 'admin')).isErr()).toBe(true)
		expect((await core.ensureUser({ subject: ' ', displayName: 'x' })).isErr()).toBe(true)
	})

	it('stores the default avatar with the account', async () => {
		await using env = await startCore()
		const { core } = env
		const stored = async (id: string) => {
			const [row] = await core.ctx.db
				.select({ avatar: users.avatar })
				.from(users)
				.where(eq(users.id, id))
			return row?.avatar ?? null
		}
		const ada = (await core.ensureUser({ subject: 'idp|1', displayName: 'Ada' })).unwrap()
		const drawn = await stored(ada.id)
		expect(drawn && sniffRasterImage(drawn)).toBe('image/png')
		expect(await core.defaultAvatar(ada.id)).toEqual(new Uint8Array(drawn!))

		// What is stored is served as it is, whatever the drawing would be today.
		const kept = new Uint8Array([1, 2, 3])
		await core.ctx.db.update(users).set({ avatar: kept }).where(eq(users.id, ada.id))
		expect(await core.defaultAvatar(ada.id)).toEqual(kept)

		// An account from before the column gets its picture when it is first asked for.
		await core.ctx.db.update(users).set({ avatar: null }).where(eq(users.id, ada.id))
		expect(await core.defaultAvatar(ada.id.toUpperCase())).toEqual(new Uint8Array(drawn!))
		expect(await stored(ada.id)).not.toBeNull()

		// The stand-ins of an anonymous thread have IDs without an account.
		expect(sniffRasterImage((await core.defaultAvatar(MISSING_ID))!)).toBe('image/png')
		expect(await core.defaultAvatar('ada')).toBeNull()
	})

	it('removes an account, handing what it wrote to Ghost', async () => {
		await using env = await startCore()
		const { core } = env
		const { admin, alice, bob, category } = await seed(core)
		const thread = (
			await core.createThread(alice, { categoryId: category.id, title: 'Hi', body: 'Opening' })
		).unwrap()
		;(await core.createPost(alice, { threadId: thread.id, body: 'Mine too' })).unwrap()
		;(await core.createPost(bob, { threadId: thread.id, body: 'Bob here' })).unwrap()
		const handlers: string[] = []
		const dispose = core.registerUserRemoval({
			id: 'test.removal',
			remove: ({ userId, ghostId }) => {
				handlers.push(`${userId}>${ghostId}`)
			},
		})
		// Nobody new gets the handle, even before Ghost exists.
		expect(
			(await core.ensureUser({ subject: 'test:ghosty', displayName: 'Ghost' })).unwrap().handle,
		).not.toBe('ghost')

		;(await core.removeUser(alice.userId!)).unwrap()
		dispose()
		const ghost = (await core.getUser('ghost')).unwrap()
		expect(ghost.displayName).toBe('Ghost')
		expect(handlers).toEqual([`${alice.userId}>${ghost.id}`])
		expect(await codeOf(core.getUser(alice.userId!))).toBe('not_found')
		// Its page shows only the name: no counts, no list.
		const profile = (await core.getUserProfile(admin, 'ghost')).unwrap()
		expect(profile).toMatchObject({
			ghost: true,
			threadCount: 0,
			postCount: 0,
			can: { edit: false },
		})
		expect(profile.threads.items).toEqual([])
		expect((await core.getUserProfile(admin, bob.userId!)).unwrap().ghost).toBe(false)
		const page = (await core.getThread(GUEST, thread.id)).unwrap()
		expect(page.thread.author.id).toBe(ghost.id)

		// Ghost is nobody's member, can't be edited, given roles or removed, and gets no mail.
		expect((await core.listUsers()).items.map((user) => user.handle)).not.toContain('ghost')
		expect((await core.communityPulse(GUEST)).newMembers.map((user) => user.id)).not.toContain(
			ghost.id,
		)
		expect(await codeOf(core.updateProfile(admin, 'ghost', { displayName: 'Boo' }))).toBe(
			'forbidden',
		)
		expect(await codeOf(core.updateProfile(bob, bob.userId!, { handle: 'ghost' }))).toBe('conflict')
		expect(await codeOf(core.grantRole(ghost.id, 'admin'))).toBe('not_found')
		expect(await codeOf(core.removeUser(ghost.id))).toBe('forbidden')
		// A second removal reuses the same Ghost.
		;(await core.removeUser(bob.userId!)).unwrap()
		expect(
			(await core.getThread(GUEST, thread.id)).unwrap().posts.items.map((post) => post.author.id),
		).toEqual([ghost.id, ghost.id, ghost.id])
	})

	it('runs a thread from creation through replies with consistent counters', async () => {
		await using env = await startCore()
		const { core } = env
		const { alice, bob, category } = await seed(core)

		const thread = (
			await core.createThread(alice, {
				categoryId: category.id,
				title: '  Hello   forum ',
				body: 'First post\r\nwith two lines',
			})
		).unwrap()
		expect(thread).toMatchObject({
			categoryId: category.id,
			title: 'Hello forum',
			author: { id: alice.userId, displayName: 'Alice' },
			replyCount: 0,
			pinned: false,
			locked: false,
		})

		const reply = (await core.createPost(bob, { threadId: thread.id, body: 'Welcome!' })).unwrap()
		expect(reply).toMatchObject({
			threadId: thread.id,
			author: { displayName: 'Bob' },
			body: 'Welcome!',
			deleted: false,
			editedAt: null,
			can: { edit: true, delete: true },
		})

		const listing = (await core.listThreads(GUEST, category.slug)).unwrap()
		expect(listing.category).toMatchObject({ slug: 'general', threadCount: 1, postCount: 2 })
		expect(listing.can.createThread).toBe(false)
		expect(listing.threads).toMatchObject({ page: 1, total: 1 })
		expect(listing.threads.items[0]).toMatchObject({ id: thread.id, replyCount: 1 })
		expect(Date.parse(listing.threads.items[0].lastPostAt)).toBeGreaterThanOrEqual(
			Date.parse(thread.createdAt),
		)

		const detail = (await core.getThread(bob, thread.id)).unwrap()
		expect(detail.posts.total).toBe(2)
		expect(detail.posts.items.map((post) => post.body)).toEqual([
			'First post\nwith two lines',
			'Welcome!',
		])
		// The opening post is never deletable on its own; Bob may only touch his reply.
		expect(detail.posts.items.map((post) => post.can)).toEqual([
			{ edit: false, delete: false },
			{ edit: true, delete: true },
		])
		expect(detail.can).toEqual({
			reply: true,
			edit: false,
			delete: false,
			moderate: false,
			move: false,
		})
	})

	it("counts what is new in a list since an instant, leaving out the viewer's own posts", async () => {
		await using env = await startCore()
		const { core } = env
		const { admin, alice, bob, category: general } = await seed(core)
		const staff = (await core.createCategory(admin, { name: 'Staff' })).unwrap()
		await restrict(core, admin, staff.id, { view: 'moderator' })
		const old = (
			await core.createThread(alice, { categoryId: general.id, title: 'Old', body: 'a' })
		).unwrap()
		const since = old.lastPostAt
		await tick()
		const counted = async (principal: Principal, query: Omit<ActivityQuery, 'since'> = {}) =>
			(await core.activitySince(principal, { since, ...query })).unwrap().count

		expect(await counted(GUEST)).toBe(0)

		// Bob replies to the old thread and starts a new one; the hidden category gets one too.
		;(await core.createPost(bob, { threadId: old.id, body: 'reply' })).unwrap()
		;(await core.createThread(bob, { categoryId: general.id, title: 'New', body: 'b' })).unwrap()
		;(await core.createThread(admin, { categoryId: staff.id, title: 'Hush', body: 'c' })).unwrap()

		expect(await counted(GUEST)).toBe(2)
		expect(await counted(alice)).toBe(2)
		// Only what others wrote counts, and only where the viewer may look.
		expect(await counted(bob)).toBe(0)
		expect(await counted(admin)).toBe(2)
		expect(await counted(GUEST, { sort: 'new' })).toBe(1)
		expect(await counted(bob, { sort: 'new' })).toBe(0)
		expect(await counted(GUEST, { categorySlug: 'general' })).toBe(2)
		expect(await counted(admin, { categorySlug: staff.slug })).toBe(0)
		expect(await codeOf(core.activitySince(bob, { since, categorySlug: staff.slug }))).toBe(
			'not_found',
		)
		expect(await codeOf(core.activitySince(GUEST, { since, categorySlug: 'nowhere' }))).toBe(
			'not_found',
		)
		// Without a follow graph the 「关注」 feed is empty, so nothing is new in it either.
		expect(await counted(alice, { scope: 'following' })).toBe(0)

		// A post that was deleted again is not news.
		await tick()
		const oops = (await core.createPost(bob, { threadId: old.id, body: 'oops' })).unwrap()
		const justBefore = new Date(Date.parse(oops.createdAt) - 1).toISOString()
		expect((await core.activitySince(alice, { since: justBefore })).unwrap().count).toBe(1)
		;(await core.deletePost(bob, oops.id)).unwrap()
		expect((await core.activitySince(alice, { since: justBefore })).unwrap().count).toBe(0)

		const malformed = ['', 'yesterday', '2026-13-45T00:00:00Z', '2026-01-01']
		expect(
			await Promise.all(malformed.map((bad) => codeOf(core.activitySince(GUEST, { since: bad })))),
		).toEqual(malformed.map(() => 'invalid'))
	})

	it('counts new replies in a thread since an instant and names the first new floor', async () => {
		await using env = await startCore()
		const { core } = env
		const { admin, alice, bob, category } = await seed(core)
		const thread = (
			await core.createThread(alice, { categoryId: category.id, title: 'Talk', body: 'a' })
		).unwrap()
		const since = thread.lastPostAt
		await tick()
		const activity = async (principal: Principal) =>
			(await core.threadActivitySince(principal, thread.ref, since)).unwrap()

		expect(await activity(GUEST)).toEqual({ count: 0, floor: null })
		;(await core.createPost(alice, { threadId: thread.id, body: 'mine' })).unwrap()
		const floor = (await core.createPost(bob, { threadId: thread.id, body: 'two' })).unwrap()
		;(
			await core.createPost(bob, { threadId: thread.id, body: 'inside', parentId: floor.id })
		).unwrap()

		expect(await activity(GUEST)).toEqual({ count: 3, floor: 2 })
		expect(await activity(alice)).toEqual({ count: 2, floor: 3 })
		expect(await activity(bob)).toEqual({ count: 1, floor: 2 })

		expect(await codeOf(core.threadActivitySince(GUEST, thread.ref, 'soon'))).toBe('invalid')
		expect(await codeOf(core.threadActivitySince(GUEST, '999999', since))).toBe('not_found')
		await restrict(core, admin, category.id, { view: 'moderator' })
		expect(await codeOf(core.threadActivitySince(alice, thread.ref, since))).toBe('not_found')
		expect((await core.threadActivitySince(admin, thread.ref, since)).unwrap().count).toBe(3)
	})

	it('long-polls: answers when someone else writes, waits out own posts, and times out', async () => {
		await using env = await startCore()
		const { core } = env
		const { alice, bob, category } = await seed(core)
		const old = (
			await core.createThread(alice, { categoryId: category.id, title: 'Old', body: 'a' })
		).unwrap()
		const since = old.lastPostAt
		await tick()

		// Nothing new: the wait runs out and answers what it counted.
		const started = Date.now()
		expect(
			(await core.awaitActivity(alice, { since }, { known: 0, waitMs: 80 })).unwrap().count,
		).toBe(0)
		expect(Date.now() - started).toBeGreaterThanOrEqual(70)

		// Someone else's reply wakes the list and the thread long before the wait would end.
		const list = core.awaitActivity(alice, { since }, { known: 0, waitMs: 5_000 })
		const inCategory = core.awaitActivity(
			alice,
			{ since, categorySlug: category.slug },
			{ known: 0, waitMs: 5_000 },
		)
		const inThread = core.awaitThreadActivity(alice, old.ref, since, { known: 0, waitMs: 5_000 })
		await tick()
		const woke = Date.now()
		;(await core.createPost(bob, { threadId: old.id, body: 'news' })).unwrap()
		expect((await list).unwrap().count).toBe(1)
		expect((await inCategory).unwrap().count).toBe(1)
		expect((await inThread).unwrap()).toMatchObject({ count: 1, floor: 2 })
		expect(Date.now() - woke).toBeLessThan(2_000)

		// Already more than known: at once. Own posts wake the wait but do not end it.
		const done = Date.now()
		expect(
			(await core.awaitActivity(alice, { since }, { known: 0, waitMs: 5_000 })).unwrap().count,
		).toBe(1)
		expect(Date.now() - done).toBeLessThan(1_000)
		const own = core.awaitActivity(alice, { since }, { known: 1, waitMs: 600 })
		await tick()
		;(await core.createPost(alice, { threadId: old.id, body: 'mine' })).unwrap()
		expect((await own).unwrap().count).toBe(1)

		// A request that goes away stops waiting.
		const gone = new AbortController()
		const aborted = core.awaitActivity(
			alice,
			{ since },
			{
				known: 1,
				waitMs: 5_000,
				signal: gone.signal,
			},
		)
		await tick()
		gone.abort()
		expect((await aborted).unwrap().count).toBe(1)
	})

	it('rejects writes from guests and from members without the right', async () => {
		await using env = await startCore()
		const { core } = env
		const { admin, alice, bob, category } = await seed(core)
		const thread = (
			await core.createThread(alice, { categoryId: category.id, title: 'Rules', body: 'Be kind' })
		).unwrap()
		const opening = (await core.getThread(alice, thread.id)).unwrap().posts.items[0]

		expect(
			await codeOf(core.createThread(GUEST, { categoryId: category.id, title: 't', body: 'b' })),
		).toBe('unauthenticated')
		expect(await codeOf(core.createPost(GUEST, { threadId: thread.id, body: 'b' }))).toBe(
			'unauthenticated',
		)
		expect(await codeOf(core.createCategory(alice, { name: 'Mine' }))).toBe('forbidden')
		expect(await codeOf(core.updatePost(bob, opening.id, { body: 'hijacked' }))).toBe('forbidden')
		expect(await codeOf(core.updateThread(bob, thread.id, { title: 'hijacked' }))).toBe('forbidden')
		expect(await codeOf(core.updateThread(alice, thread.id, { pinned: true }))).toBe('forbidden')
		expect(await codeOf(core.deleteThread(bob, thread.id))).toBe('forbidden')

		// Locking freezes the thread for members, including its author, but not for staff.
		;(await core.updateThread(admin, thread.id, { locked: true })).unwrap()
		expect(await codeOf(core.createPost(bob, { threadId: thread.id, body: 'late' }))).toBe(
			'forbidden',
		)
		expect(await codeOf(core.updatePost(alice, opening.id, { body: 'edited' }))).toBe('forbidden')
		expect((await core.createPost(admin, { threadId: thread.id, body: 'Closed.' })).isOk()).toBe(
			true,
		)
		// Nothing above changed what Alice wrote.
		expect((await core.getThread(GUEST, thread.id)).unwrap().posts.items[0].body).toBe('Be kind')
	})

	it('edits posts with history and hides deleted posts and threads', async () => {
		await using env = await startCore()
		const { core } = env
		const { admin, alice, bob, category } = await seed(core)
		const thread = (
			await core.createThread(alice, { categoryId: category.id, title: 'Draft', body: 'v1' })
		).unwrap()
		const reply = (await core.createPost(bob, { threadId: thread.id, body: 'typo' })).unwrap()
		const opening = (await core.getThread(alice, thread.id)).unwrap().posts.items[0]

		const unchanged = (await core.updatePost(bob, reply.id, { body: 'typo' })).unwrap()
		expect(unchanged.editedAt).toBeNull()
		const edited = (await core.updatePost(bob, reply.id, { body: 'fixed' })).unwrap()
		expect(edited.body).toBe('fixed')
		expect(edited.editedAt).not.toBeNull()
		expect((await core.updateThread(alice, thread.id, { title: 'Final' })).unwrap().title).toBe(
			'Final',
		)

		// The history lists the original, each edit and who made it; a moderator's edit counts too.
		const original = (await core.getPostHistory(GUEST, opening.id)).unwrap()
		expect(original.versions).toMatchObject([
			{ number: 1, body: 'v1', editor: { id: alice.userId } },
		])
		;(await core.updatePost(admin, reply.id, { body: 'fixed!' })).unwrap()
		const history = (await core.getPostHistory(GUEST, reply.id)).unwrap()
		expect(
			history.versions.map((version) => [version.number, version.body, version.editor.id]),
		).toEqual([
			[1, 'typo', bob.userId],
			[2, 'fixed', bob.userId],
			[3, 'fixed!', admin.userId],
		])
		expect(history.versions[0]?.createdAt).toBe(reply.createdAt)
		expect(await codeOf(core.getPostHistory(GUEST, MISSING_ID))).toBe('not_found')

		expect(await codeOf(core.deletePost(alice, opening.id))).toBe('conflict')
		expect(await codeOf(core.deletePost(alice, reply.id))).toBe('forbidden')
		;(await core.deletePost(bob, reply.id)).unwrap()
		const afterDelete = (await core.getThread(bob, thread.id)).unwrap()
		expect(afterDelete.thread.replyCount).toBe(0)
		expect(afterDelete.category.postCount).toBe(1)
		expect(afterDelete.posts.items[1]).toMatchObject({
			id: reply.id,
			deleted: true,
			body: '',
			can: { edit: false, delete: false },
		})
		// A deleted post can be neither edited nor deleted twice.
		expect(await codeOf(core.updatePost(bob, reply.id, { body: 'again' }))).toBe('not_found')
		expect(await codeOf(core.deletePost(bob, reply.id))).toBe('not_found')

		expect(await codeOf(core.deleteCategory(admin, category.id))).toBe('conflict')
		;(await core.deleteThread(alice, thread.id)).unwrap()
		expect(await codeOf(core.getThread(admin, thread.id))).toBe('not_found')
		expect(await codeOf(core.createPost(bob, { threadId: thread.id, body: 'x' }))).toBe('not_found')
		const listing = (await core.listThreads(GUEST, category.slug)).unwrap()
		expect(listing.threads.total).toBe(0)
		expect(listing.category).toMatchObject({ threadCount: 0, postCount: 0 })

		const empty = (await core.createCategory(admin, { name: 'Empty' })).unwrap()
		;(await core.deleteCategory(admin, empty.id)).unwrap()
		// The stream the migration seeds stays, and cannot be removed.
		const slugs = (await core.listCategories(GUEST)).map((item) => item.slug)
		expect(slugs.toSorted()).toEqual(['general', 'stream'])
		const stream = (await core.listCategories(GUEST)).find((item) => item.kind === 'stream')!
		expect(await codeOf(core.deleteCategory(admin, stream.id))).toBe('conflict')
	})
})

describe('notes, moves, replies inside floors and hot (M6.1)', () => {
	it('nests replies one level inside floors and locates any floor on its page', async () => {
		await using env = await startCore()
		const { core } = env
		const { admin, alice, bob, category } = await seed(core)
		const events: PostAfterWriteEvent[] = []
		const listen = core.registerPostHook({
			id: 'test.nesting',
			afterWrite: (event) => {
				events.push(event)
			},
		})
		const thread = (
			await core.createThread(alice, { categoryId: category.id, title: 'Nest', body: 'op' })
		).unwrap()
		const opening = (await core.getThread(GUEST, thread.id)).unwrap().posts.items[0]
		const floor2 = (await core.createPost(bob, { threadId: thread.id, body: 'two' })).unwrap()
		// Answering the opening post is an ordinary reply.
		const floor3 = (
			await core.createPost(admin, { threadId: thread.id, body: 'three', parentId: opening.id })
		).unwrap()
		expect(floor3.parentId).toBeNull()

		const inner = (
			await core.createPost(alice, { threadId: thread.id, body: 'in two', parentId: floor2.id })
		).unwrap()
		expect(inner).toMatchObject({ number: 4, parentId: floor2.id, replyTo: null })
		expect(events.at(-1)).toMatchObject({
			kind: 'post.created',
			parentId: floor2.id,
			parentAuthorId: bob.userId,
			replyToAuthorId: null,
			threadKind: 'topic',
		})
		// Answering a reply stays in the same floor and names who it answers.
		const answer = (
			await core.createPost(bob, { threadId: thread.id, body: 'back', parentId: inner.id })
		).unwrap()
		expect(answer).toMatchObject({
			parentId: floor2.id,
			replyTo: { id: alice.userId, displayName: 'Alice' },
		})
		expect(events.at(-1)).toMatchObject({ replyToAuthorId: alice.userId })
		for (const body of ['a', 'b']) {
			// oxlint-disable-next-line no-await-in-loop -- floors are numbered in order.
			;(await core.createPost(admin, { threadId: thread.id, body, parentId: floor2.id })).unwrap()
		}
		expect(
			await codeOf(core.createPost(bob, { threadId: thread.id, body: 'x', parentId: MISSING_ID })),
		).toBe('not_found')

		const detail = (await core.getThread(GUEST, thread.id)).unwrap()
		expect(detail.thread.replyCount).toBe(6)
		expect(detail.posts.total).toBe(3)
		expect(detail.posts.items.map((post) => post.number)).toEqual([1, 2, 3])
		const two = detail.posts.items[1]
		expect(two.replies?.total).toBe(4)
		expect(two.replies?.items.map((post) => post.body)).toEqual(['in two', 'back', 'a'])
		expect(two.replies?.items[1].replyTo).toMatchObject({ handle: expect.any(String) })
		expect(detail.posts.items[0].replies).toEqual({ items: [], total: 0 })

		const expanded = (await core.getThread(GUEST, thread.id, { expandFloor: 2 })).unwrap()
		expect(expanded.posts.items[1].replies?.items).toHaveLength(4)

		const rest = (await core.listReplies(GUEST, floor2.id, { page: 2, pageSize: 3 })).unwrap()
		expect(rest).toMatchObject({ total: 4, page: 2 })
		expect(rest.items.map((post) => post.body)).toEqual(['b'])

		// A deleted reply leaves the floor without a placeholder.
		;(await core.deletePost(alice, inner.id)).unwrap()
		const after = (await core.getThread(GUEST, thread.id)).unwrap()
		expect(after.posts.items[1].replies?.total).toBe(3)
		expect(after.thread.replyCount).toBe(5)

		expect((await core.locateFloor(GUEST, thread.ref, 5, { pageSize: 2 })).unwrap()).toEqual({
			threadRef: thread.ref,
			floor: 5,
			page: 1,
			parentFloor: 2,
		})
		expect((await core.locateFloor(GUEST, thread.ref, 3, { pageSize: 2 })).unwrap()).toMatchObject({
			page: 2,
			parentFloor: null,
		})
		expect(await codeOf(core.locateFloor(GUEST, thread.ref, 99))).toBe('not_found')
		listen()
	})

	it('ranks hot threads by replies and engagement decaying with age', async () => {
		await using env = await startCore()
		const { core } = env
		const { alice, bob, category } = await seed(core)
		const open = async (title: string) =>
			(await core.createThread(alice, { categoryId: category.id, title, body: 'x' })).unwrap()
		const quiet = await open('quiet')
		const liked = await open('liked')
		const busy = await open('busy')
		;(await core.createPost(bob, { threadId: busy.id, body: 'reply' })).unwrap()
		await core.adjustEngagement(liked.id, 3)
		// Engagement never goes below zero.
		await core.adjustEngagement(quiet.id, -5)

		const hot = await core.listRecentThreads(GUEST, {}, { sort: 'hot' })
		expect(hot.items.map((item) => item.title)).toEqual(['liked', 'busy', 'quiet'])
	})
})

describe('follow graph slot (M6.2)', () => {
	it('builds the following feed from the graph, within what the reader may see', async () => {
		await using env = await startCore()
		const { core } = env
		const { admin, alice, bob, category } = await seed(core)
		const hidden = (await core.createCategory(admin, { name: 'Staff' })).unwrap()
		const titles = async (principal: Principal) =>
			(await core.listRecentThreads(principal, {}, { scope: 'following' })).items
				.map((item) => item.title)
				.toSorted()
		await core.createThread(alice, { categoryId: category.id, title: 'Mine', body: 'x' })
		await core.createThread(bob, { categoryId: category.id, title: 'Bob', body: 'x' })
		await core.createThread(admin, { categoryId: hidden.id, title: 'Secret', body: 'x' })

		// No graph: no such feed.
		expect(await titles(alice)).toEqual([])
		expect(await core.followingOf(alice)).toEqual({ available: false, any: false })

		const dispose = core.registerFollowGraph({
			id: 'test.graph',
			following: () => Promise.resolve({ userIds: [bob.userId ?? ''], categoryIds: [hidden.id] }),
		})
		const hide = core.registerPermissionPolicy({
			id: 'test.hide-staff',
			evaluate: ({ action, resource }) =>
				action === 'category.view' && resource.categoryId === hidden.id ? 'deny' : 'abstain',
		})
		expect(await titles(alice)).toEqual(['Bob', 'Mine'])
		expect(await titles(GUEST)).toEqual([])
		expect(await core.followingOf(alice)).toEqual({ available: true, any: true })
		expect(await core.followingOf(GUEST)).toEqual({ available: false, any: false })
		hide()
		expect(await titles(alice)).toEqual(['Bob', 'Mine', 'Secret'])

		expect(() =>
			core.registerFollowGraph({
				id: 'test.other',
				following: () => Promise.resolve({ userIds: [], categoryIds: [] }),
			}),
		).toThrow(/already installed/)
		dispose()
	})
})

/** A thread whose opening post has the given source; returns a reader of that post. */
async function openingPost(core: ForumCorePlugin, body: string) {
	const { alice, category } = await seed(core)
	const thread = (
		await core.createThread(alice, { categoryId: category.id, title: 'Content', body })
	).unwrap()
	return async (from: ForumCorePlugin = core) =>
		(await from.getThread(alice, thread.id)).unwrap().posts.items[0]
}

describe('content renderer', () => {
	it('shows posts as escaped plain text without a renderer', async () => {
		await using env = await startCore()
		const { core } = env
		const read = await openingPost(core, `<b>1 & 2</b>\n"it's"`)

		expect(await read()).toMatchObject({
			body: `<b>1 & 2</b>\n"it's"`,
			bodyFormat: 'plain',
			bodyHtml: '&lt;b&gt;1 &amp; 2&lt;/b&gt;\n&quot;it&#39;s&quot;',
		})
	})

	it('falls back to plain text when the renderer throws', async () => {
		await using env = await startCore([BrokenRendererPlugin])
		const { core } = env
		const read = await openingPost(core, 'a < b')

		expect(await read()).toMatchObject({ bodyFormat: 'plain', bodyHtml: 'a &lt; b' })
	})

	it('filters renderer output down to the allowlist', async () => {
		await using env = await startCore([RawHtmlPlugin])
		const { core } = env
		const source = [
			'<h1>t</h1><h2 id="x" onclick="evil()">ok</h2>',
			'<script>alert(1)</script><style>p{}</style><img src=x onerror=alert(1)>',
			'<p style="color:red">text <span class="a">span</span></p>',
			'<a href="javascript:alert(1)">js</a>',
			'<a href="//evil.example/x">relative protocol</a>',
			'<a href="/\\evil.example/x">backslash</a><a href=" JaVaScRiPt:alert(1)">case</a>',
			'<a href="https://example.com/a" target="_blank" rel="opener">out</a>',
			'<a href="/c/general" rel="x">in</a><a href="mailto:a@example.com">mail</a>',
			'<pre><code class="language-ts evil">code</code></pre><ol start="3"><li>x</li></ol>',
			'<iframe src="https://example.com"></iframe><form><input name="q"></form>',
			'<img src="/api/forum/ext/forum-attachments/files/0b9e8f1c-3a2d-4c5e-9f10-1234567890ab" alt="a" onerror="x()" width="9"><img src="https://example.com/api/forum/ext/forum-attachments/files/0b9e8f1c-3a2d-4c5e-9f10-1234567890ab">',
			'<table style="width:9px" border="1"><thead><tr><th align="center" onclick="x()">h</th></tr></thead><tbody><tr><td align="justify" colspan="2">c</td></tr></tbody><tfoot><tr><td>f</td></tr></tfoot></table>',
			'<details class="spoiler evil" open><summary onclick="x()">t</summary><span class="spoiler">s</span></details>',
		].join('\n')
		const read = await openingPost(core, source)

		expect((await read()).bodyHtml).toBe(
			[
				't<h2>ok</h2>',
				'',
				'<p>text <span>span</span></p>',
				'<a>js</a>',
				'<a>relative protocol</a>',
				'<a>backslash</a><a>case</a>',
				'<a href="https://example.com/a" rel="nofollow ugc noopener">out</a>',
				'<a href="/c/general">in</a><a href="mailto:a@example.com">mail</a>',
				'<pre><code class="language-ts">code</code></pre><ol start="3"><li>x</li></ol>',
				'',
				'<img src="/api/forum/ext/forum-attachments/files/0b9e8f1c-3a2d-4c5e-9f10-1234567890ab" alt="a" loading="lazy" decoding="async" />',
				'<table><thead><tr><th align="center">h</th></tr></thead><tbody><tr><td>c</td></tr></tbody><tr><td>f</td></tr></table>',
				'<details class="spoiler"><summary>t</summary><span class="spoiler">s</span></details>',
			].join('\n'),
		)
	})
})

describe('entity extensions and UI slots', () => {
	it('attaches extension data in one batch per page, only while the contributor runs', async () => {
		await using env = await startCore()
		const { harness, core } = env
		const { alice, bob, category } = await seed(core)
		const thread = (
			await core.createThread(alice, { categoryId: category.id, title: 'Ext', body: 'one' })
		).unwrap()
		;(await core.createPost(bob, { threadId: thread.id, body: 'two' })).unwrap()
		const read = async () => (await core.getThread(bob, thread.id)).unwrap()

		expect((await read()).posts.items.map((post) => post.ext)).toEqual([{}, {}])
		expect(core.uiSlots()).toEqual([])
		expect(core.runningExtensions()).toEqual([])

		badgeBatches.length = 0
		harness.register(BadgePlugin)
		await harness.runtime.start('test-badge')
		expect(core.uiSlots()).toEqual([
			{ slot: 'post.footer', extId: 'test.badge' },
			{ slot: 'post.actions', extId: 'test.badge' },
		])
		expect(core.runningExtensions()).toEqual(['test.badge'])
		const page = await read()
		expect(page.posts.items.map((post) => post.ext)).toEqual([
			{ 'test.badge': { seenBy: bob.userId } },
			{ 'test.badge': { seenBy: bob.userId } },
		])
		expect(page.thread.ext).toEqual({})
		expect(badgeBatches).toEqual([page.posts.items.map((post) => post.id)])
		// A post that a write returns carries the data as well.
		const third = (await core.createPost(alice, { threadId: thread.id, body: 'three' })).unwrap()
		expect(third.ext).toEqual({ 'test.badge': { seenBy: alice.userId } })

		await harness.runtime.stop('test-badge')
		expect(core.uiSlots()).toEqual([])
		expect(core.runningExtensions()).toEqual([])
		expect((await read()).posts.items.map((post) => post.ext)).toEqual([{}, {}, {}])
	})

	it('lists an extension that serves only pages and fills no slot', async () => {
		await using env = await startCore()
		const { core } = env
		const dispose = core.registerUiSlots({ id: 'test.pages-only', slots: [] })
		expect(core.runningExtensions()).toEqual(['test.pages-only'])
		expect(core.uiSlots()).toEqual([])
		expect(() => core.registerUiSlots({ id: 'test.pages-only', slots: [] })).toThrow(/already/)
		dispose()
		expect(core.runningExtensions()).toEqual([])
	})

	it('serves pages without an extension that throws or does not answer', async () => {
		await using env = await startCore([BadgePlugin, FaultyExtensionsPlugin])
		const { core } = env
		const { alice, category } = await seed(core)
		// Creating the thread already waits out the extension that never answers.
		const thread = (
			await core.createThread(alice, { categoryId: category.id, title: 'Faulty', body: 'x' })
		).unwrap()
		expect(thread.ext).toEqual({})

		const page = (await core.getThread(alice, thread.id)).unwrap()
		expect(page.thread.ext).toEqual({})
		expect(page.posts.items[0]?.ext).toEqual({ 'test.badge': { seenBy: alice.userId } })
	})

	it('summarises threads in the order asked, leaving out what the reader cannot see', async () => {
		await using env = await startCore()
		const { core } = env
		const { admin, alice, category } = await seed(core)
		const staff = (await core.createCategory(admin, { name: 'Staff' })).unwrap()
		await restrict(core, admin, staff.id, { view: 'moderator' })
		const one = (
			await core.createThread(alice, { categoryId: category.id, title: 'One', body: 'x' })
		).unwrap()
		const two = (
			await core.createThread(alice, { categoryId: category.id, title: 'Two', body: 'x' })
		).unwrap()
		const hidden = (
			await core.createThread(admin, { categoryId: staff.id, title: 'Hidden', body: 'x' })
		).unwrap()
		const gone = (
			await core.createThread(alice, { categoryId: category.id, title: 'Gone', body: 'x' })
		).unwrap()
		;(await core.deleteThread(alice, gone.ref)).unwrap()
		const ids = [two.id, hidden.id, gone.id, one.id, two.id, 'nope']

		const forGuest = await core.getThreadSummaries(GUEST, ids)
		expect(forGuest.map((thread) => thread.title)).toEqual(['Two', 'One'])
		expect(forGuest[0]?.category).toEqual({ id: category.id, slug: category.slug, name: 'General' })
		expect((await core.getThreadSummaries(admin, ids)).map((thread) => thread.title)).toEqual([
			'Two',
			'Hidden',
			'One',
		])
	})

	it('computes trimmed daily average across baseline lengths', () => {
		expect(trimmedDailyAverage([])).toBeNull()
		expect(trimmedDailyAverage([5])).toBe(5)
		expect(trimmedDailyAverage([2, 4, 6, 8])).toBe(5)
		expect(trimmedDailyAverage([2, 2, 2, 2, 100])).toBe(2)
		expect(trimmedDailyAverage([5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 80, 120])).toBe(5)
	})

	it('counts how busy each category was today against trimmed baseline days', async () => {
		await using env = await startCore()
		const { core } = env
		const { admin, alice, bob, category: brandNew } = await seed(core)
		const DAY_MS = 86_400_000
		const now = Date.now()
		let establishedId: string
		let youngId: string
		let emptyId: string
		vi.useFakeTimers({ toFake: ['Date'] })
		try {
			vi.setSystemTime(now - 20 * DAY_MS)
			const established = (
				await core.createCategory(admin, { name: 'Established', slug: 'established' })
			).unwrap()
			const emptyEstablished = (
				await core.createCategory(admin, { name: 'Empty', slug: 'empty' })
			).unwrap()
			establishedId = established.id
			emptyId = emptyEstablished.id

			vi.setSystemTime(now - 4.2 * DAY_MS)
			const young = (await core.createCategory(admin, { name: 'Young', slug: 'young' })).unwrap()
			youngId = young.id
		} finally {
			vi.useRealTimers()
		}

		const establishedThread = (
			await core.createThread(alice, { categoryId: establishedId, title: 'Busy', body: 'x' })
		).unwrap()
		const youngThread = (
			await core.createThread(alice, { categoryId: youngId, title: 'New', body: 'x' })
		).unwrap()

		vi.useFakeTimers({ toFake: ['Date'] })
		try {
			const postAt = async (threadId: string, offsetDays: number, count: number) => {
				vi.setSystemTime(now - offsetDays * DAY_MS)
				for (let i = 0; i < count; i += 1) {
					// oxlint-disable-next-line eslint/no-await-in-loop -- replies in order, at the faked time.
					;(await core.createPost(alice, { threadId, body: `p-${offsetDays}-${i}` })).unwrap()
				}
			}
			await postAt(establishedThread.id, 20, 1)
			await postAt(establishedThread.id, 10.5, 2)
			await postAt(establishedThread.id, 8.5, 2)
			await postAt(establishedThread.id, 6.5, 6)
			await postAt(establishedThread.id, 4.5, 2)
			await postAt(establishedThread.id, 3.5, 8)
			await postAt(youngThread.id, 3.5, 3)
			await postAt(youngThread.id, 2.5, 3)
		} finally {
			vi.useRealTimers()
		}

		;(await core.createPost(alice, { threadId: establishedThread.id, body: 'now-a' })).unwrap()
		;(await core.createPost(bob, { threadId: establishedThread.id, body: 'now-b' })).unwrap()

		const byId = new Map((await core.categoryActivity()).map((entry) => [entry.categoryId, entry]))
		expect(byId.get(establishedId)).toEqual({
			categoryId: establishedId,
			last24h: 3,
			activeAuthors24h: 2,
			dailyAverage: 0.5,
		})
		expect(byId.get(youngId)).toEqual({
			categoryId: youngId,
			last24h: 1,
			activeAuthors24h: 1,
			dailyAverage: 2,
		})
		expect(byId.get(brandNew.id)).toEqual({
			categoryId: brandNew.id,
			last24h: 0,
			activeAuthors24h: 0,
			dailyAverage: null,
		})
		expect(byId.get(emptyId)).toEqual({
			categoryId: emptyId,
			last24h: 0,
			activeAuthors24h: 0,
			dailyAverage: 0,
		})
	})

	it('locates only posts the principal can see', async () => {
		await using env = await startCore()
		const { core } = env
		const { alice, bob, category } = await seed(core)
		const thread = (
			await core.createThread(alice, { categoryId: category.id, title: 'Where', body: 'x' })
		).unwrap()
		const reply = (await core.createPost(bob, { threadId: thread.id, body: 'y' })).unwrap()

		expect((await core.locatePost(GUEST, reply.id)).unwrap()).toEqual({
			postId: reply.id,
			threadId: thread.id,
			threadRef: thread.ref,
			postNumber: 2,
			threadKind: 'topic',
			threadAuthorId: alice.userId,
			threadTitle: 'Where',
			authorId: bob.userId,
			body: 'y',
			resource: {
				categoryId: category.id,
				threadId: thread.id,
				postId: reply.id,
				authorId: bob.userId,
				locked: false,
			},
		})
		expect(await codeOf(core.locatePost(alice, MISSING_ID))).toBe('not_found')
		expect(await codeOf(core.locatePost(alice, 'nope'))).toBe('not_found')
		;(await core.deletePost(bob, reply.id)).unwrap()
		expect(await codeOf(core.locatePost(alice, reply.id))).toBe('not_found')
	})
})

const afterWriteLog: PostAfterWriteEvent[] = []

/** Filters banned words before writes and records committed writes after they happen. */
class WordFilterHookPlugin extends definePlugin({ id: 'test-word-filter', inject: ['forum'] }) {
	override setup(): void {
		this.ctx.onDispose(
			this.forum.registerPostHook({
				id: 'test.word-filter',
				beforeWrite: (event) => {
					const text =
						event.kind === 'thread.create'
							? `${event.title} ${event.body}`
							: event.kind === 'thread.update'
								? event.title
								: event.body
					if (text.includes('FORBIDDEN')) return { code: 'forbidden', message: '账号已被限制发言' }
					if (text.includes('SPAM')) return { message: '内容包含违禁词' }
					return undefined
				},
				afterWrite: (event) => {
					afterWriteLog.push(event)
				},
			}),
		)
	}
}

class DuplicateHookPlugin extends definePlugin({ id: 'test-duplicate-hook', inject: ['forum'] }) {
	override setup(): void {
		this.ctx.onDispose(
			this.forum.registerPostHook({
				id: 'test.word-filter',
				afterWrite: () => {},
			}),
		)
	}
}

class EmptyHookPlugin extends definePlugin({ id: 'test-empty-hook', inject: ['forum'] }) {
	override setup(): void {
		this.ctx.onDispose(this.forum.registerPostHook({ id: 'test.empty-hook' }))
	}
}

class BrokenHookPlugin extends definePlugin({ id: 'test-broken-hook', inject: ['forum'] }) {
	override setup(): void {
		this.ctx.onDispose(
			this.forum.registerPostHook({
				id: 'test.broken-hook',
				beforeWrite: () => {
					throw new Error('beforeWrite bug')
				},
				afterWrite: () => Promise.reject(new Error('afterWrite bug')),
			}),
		)
	}
}

describe('post hooks registry', () => {
	it('runs beforeWrite validation and emits afterWrite events while the contributor runs', async () => {
		await using env = await startCore()
		const { harness, core } = env
		const { alice, bob, category } = await seed(core)

		afterWriteLog.length = 0
		harness.register(WordFilterHookPlugin)
		await harness.runtime.start('test-word-filter')

		// Rejected writes abort the transaction and emit no afterWrite event.
		expect(
			await codeOf(
				core.createThread(alice, { categoryId: category.id, title: 'Buy SPAM', body: 'ok' }),
			),
		).toBe('invalid')
		expect(
			await codeOf(
				core.createThread(alice, { categoryId: category.id, title: 'ok', body: 'FORBIDDEN' }),
			),
		).toBe('forbidden')
		expect(afterWriteLog).toEqual([])
		const [unchangedCat] = await core.listCategories(GUEST)
		expect(unchangedCat).toMatchObject({ threadCount: 0, postCount: 0 })

		const thread = (
			await core.createThread(alice, {
				categoryId: category.id,
				title: 'Clean title',
				body: 'Opening body',
			})
		).unwrap()
		const opening = (await core.getThread(alice, thread.id)).unwrap().posts.items[0]
		expect(afterWriteLog).toHaveLength(1)
		expect(afterWriteLog[0]).toMatchObject({
			kind: 'thread.created',
			categoryId: category.id,
			threadId: thread.id,
			postId: opening.id,
			authorId: alice.userId,
			title: 'Clean title',
			body: 'Opening body',
		})

		expect(
			await codeOf(core.createPost(bob, { threadId: thread.id, body: 'more SPAM here' })),
		).toBe('invalid')
		const reply = (
			await core.createPost(bob, { threadId: thread.id, body: 'Nice thread' })
		).unwrap()
		expect(afterWriteLog[1]).toMatchObject({
			kind: 'post.created',
			categoryId: category.id,
			threadId: thread.id,
			threadAuthorId: alice.userId,
			threadTitle: 'Clean title',
			postId: reply.id,
			authorId: bob.userId,
			body: 'Nice thread',
		})

		expect(await codeOf(core.updatePost(bob, reply.id, { body: 'SPAM edit' }))).toBe('invalid')
		// Editing with the identical body writes nothing and emits no event.
		;(await core.updatePost(bob, reply.id, { body: 'Nice thread' })).unwrap()
		expect(afterWriteLog).toHaveLength(2)

		;(await core.updatePost(bob, reply.id, { body: 'Edited reply' })).unwrap()
		expect(afterWriteLog[2]).toMatchObject({
			kind: 'post.updated',
			categoryId: category.id,
			threadId: thread.id,
			threadTitle: 'Clean title',
			postId: reply.id,
			authorId: bob.userId,
			opening: false,
			body: 'Edited reply',
		})

		expect(await codeOf(core.updateThread(alice, thread.id, { title: 'SPAM title' }))).toBe(
			'invalid',
		)
		;(await core.updateThread(alice, thread.id, { title: 'Renamed title' })).unwrap()
		expect(afterWriteLog[3]).toMatchObject({
			kind: 'thread.updated',
			categoryId: category.id,
			threadId: thread.id,
			postId: opening.id,
			authorId: alice.userId,
			title: 'Renamed title',
			body: 'Opening body',
		})

		;(await core.deletePost(bob, reply.id)).unwrap()
		expect(afterWriteLog[4]).toMatchObject({
			kind: 'post.deleted',
			categoryId: category.id,
			threadId: thread.id,
			postId: reply.id,
			authorId: bob.userId,
		})

		;(await core.deleteThread(alice, thread.id)).unwrap()
		expect(afterWriteLog[5]).toMatchObject({
			kind: 'thread.deleted',
			categoryId: category.id,
			threadId: thread.id,
			authorId: alice.userId,
		})

		await harness.runtime.stop('test-word-filter')
		expect(
			(
				await core.createThread(alice, {
					categoryId: category.id,
					title: 'SPAM is allowed after stop',
					body: 'ok',
				})
			).isOk(),
		).toBe(true)
		expect(afterWriteLog).toHaveLength(6)
	})

	it('isolates broken hooks, rejects bad registrations and survives core restarts', async () => {
		await using env = await startCore([WordFilterHookPlugin, BrokenHookPlugin])
		const { harness, core: before } = env
		const { alice, category } = await seed(before)

		// BrokenHookPlugin throws in both beforeWrite and afterWrite, yet normal writes succeed.
		expect(
			(await before.createThread(alice, { categoryId: category.id, title: 'T', body: 'B' })).isOk(),
		).toBe(true)

		const core = await env.restart()
		expect(core).not.toBe(before)

		await expectStartFail(harness, DuplicateHookPlugin)
		await expectStartFail(harness, EmptyHookPlugin)
	})
})

const inboxDeliveries: ForumNotification[] = []
const mailDeliveries: ForumNotification[] = []

class InboxChannelPlugin extends definePlugin({ id: 'test-inbox-channel', inject: ['forum'] }) {
	override setup(): void {
		this.ctx.onDispose(
			this.forum.registerNotificationChannel({
				id: 'test.inbox',
				deliver: (notification) => {
					inboxDeliveries.push(notification)
				},
			}),
		)
	}
}

class MailAndBrokenChannelPlugin extends definePlugin({
	id: 'test-mail-broken-channel',
	inject: ['forum'],
}) {
	override setup(): void {
		this.ctx.onDispose(
			this.forum.registerNotificationChannel({
				id: 'test.broken-channel',
				deliver: () => Promise.reject(new Error('smtp down')),
			}),
		)
		this.ctx.onDispose(
			this.forum.registerNotificationChannel({
				id: 'test.mail',
				deliver: async (notification) => {
					await Promise.resolve()
					mailDeliveries.push(notification)
				},
			}),
		)
	}
}

class DuplicateChannelPlugin extends definePlugin({
	id: 'test-duplicate-channel',
	inject: ['forum'],
}) {
	override setup(): void {
		this.ctx.onDispose(
			this.forum.registerNotificationChannel({
				id: 'test.inbox',
				deliver: () => {},
			}),
		)
	}
}

describe('notification channels registry', () => {
	it('delivers notifications across running channels and isolates channel failures', async () => {
		await using env = await startCore()
		const { harness, core: initialCore } = env
		let core = initialCore
		const sample: ForumNotification = {
			id: '00000000-0000-4000-8000-000000000099',
			recipientId: '00000000-0000-4000-8000-000000000001',
			kind: 'thread.reply',
			title: 'Bob 回复了你的主题',
			path: '/t/1#post-2',
			createdAt: new Date().toISOString(),
		}

		inboxDeliveries.length = 0
		mailDeliveries.length = 0
		expect(await core.deliverNotification(sample)).toEqual([])

		harness.register(InboxChannelPlugin)
		harness.register(MailAndBrokenChannelPlugin)
		await harness.runtime.start('test-inbox-channel')
		await harness.runtime.start('test-mail-broken-channel')
		expect(await core.deliverNotification(sample)).toEqual(['test.inbox', 'test.mail'])
		expect(inboxDeliveries).toEqual([sample])
		expect(mailDeliveries).toEqual([sample])

		core = await env.restart()

		await harness.runtime.stop('test-mail-broken-channel')
		expect(await core.deliverNotification(sample)).toEqual(['test.inbox'])
		expect(inboxDeliveries).toHaveLength(2)
		expect(mailDeliveries).toHaveLength(1)

		await expectStartFail(harness, DuplicateChannelPlugin)
	})
})

const searchQueries: SearchProviderQuery[] = []

class FakeSearchPlugin extends definePlugin({ id: 'test-fake-search', inject: ['forum'] }) {
	override setup(): void {
		this.ctx.onDispose(
			this.forum.registerSearchProvider({
				id: 'test.search',
				search: async (query) => {
					searchQueries.push(query)
					const posts = await this.forum.listIndexablePosts()
					const matched = posts.filter(
						(post) =>
							query.categoryIds.includes(post.categoryId) &&
							(query.authorId === undefined || post.authorId === query.authorId) &&
							(!query.threadsOnly || post.opening) &&
							`${post.threadTitle} ${post.body}`.toLowerCase().includes(query.query.toLowerCase()),
					)
					return {
						items: matched.map((post) => ({
							postId: post.postId,
							threadId: post.threadId,
							categoryId: post.categoryId,
							authorId: post.authorId,
							opening: post.opening,
							title: post.threadTitle,
							snippetHtml: `<script>evil()</script><mark>${query.query}</mark> in <b>${post.body}</b>`,
							createdAt: post.createdAt,
						})),
						total: matched.length,
					}
				},
			}),
		)
	}
}

class SecondSearchPlugin extends definePlugin({ id: 'test-second-search', inject: ['forum'] }) {
	override setup(): void {
		this.ctx.onDispose(
			this.forum.registerSearchProvider({
				id: 'test.second-search',
				search: () => Promise.resolve({ items: [], total: 0 }),
			}),
		)
	}
}

class BrokenSearchPlugin extends definePlugin({ id: 'test-broken-search', inject: ['forum'] }) {
	override setup(): void {
		this.ctx.onDispose(
			this.forum.registerSearchProvider({
				id: 'test.broken-search',
				search: () => Promise.reject(new Error('index corrupt')),
			}),
		)
	}
}

describe('search providers registry and indexable post scan', () => {
	it('scans visible posts in batches and serves search only while a provider runs', async () => {
		await using env = await startCore()
		const { harness, core: initialCore } = env
		let core = initialCore
		const { alice, bob, category } = await seed(core)

		const thread = (
			await core.createThread(alice, {
				categoryId: category.id,
				title: '乒乓球拍推荐',
				body: '求推荐底板',
			})
		).unwrap()
		const reply = (
			await core.createPost(bob, { threadId: thread.id, body: '乒乓球胶皮也很重要' })
		).unwrap()
		const doomed = (
			await core.createPost(bob, { threadId: thread.id, body: '将被删除的回复' })
		).unwrap()
		;(await core.deletePost(bob, doomed.id)).unwrap()

		// Backfill cursor scan skips deleted posts and respects afterPostId + limit.
		const firstBatch = await core.listIndexablePosts({ limit: 1 })
		expect(firstBatch).toHaveLength(1)
		const secondBatch = await core.listIndexablePosts({
			afterPostId: firstBatch[0].postId,
			limit: 10,
		})
		expect(secondBatch).toHaveLength(1)
		expect([...firstBatch, ...secondBatch].map((item) => item.body).toSorted()).toEqual([
			'乒乓球胶皮也很重要',
			'求推荐底板',
		])

		expect(core.searchAvailable()).toBe(false)
		expect(await codeOf(core.search(GUEST, { query: '乒乓' }))).toBe('unavailable')

		searchQueries.length = 0
		harness.register(FakeSearchPlugin)
		await harness.runtime.start('test-fake-search')
		expect(core.searchAvailable()).toBe(true)

		expect(await codeOf(core.search(GUEST, { query: '   ' }))).toBe('invalid')
		expect(await codeOf(core.search(GUEST, { query: '乒乓', categoryId: MISSING_ID }))).toBe(
			'not_found',
		)
		expect(await codeOf(core.search(GUEST, { query: '乒乓', authorId: 'bad-id' }))).toBe(
			'not_found',
		)

		const allHits = (await core.search(GUEST, { query: '乒乓' })).unwrap()
		expect(allHits.total).toBe(2)
		expect(allHits.items.find((hit) => hit.postId === reply.id)).toMatchObject({
			threadId: thread.id,
			categoryId: category.id,
			opening: false,
			title: '乒乓球拍推荐',
			snippetHtml: '<mark>乒乓</mark> in 乒乓球胶皮也很重要',
			author: { id: bob.userId, displayName: 'Bob' },
		})

		const topicOnly = (
			await core.search(GUEST, {
				query: '乒乓',
				categoryId: category.id,
				authorId: alice.userId!,
				threadsOnly: true,
			})
		).unwrap()
		expect(topicOnly.items).toHaveLength(1)
		expect(topicOnly.items[0]).toMatchObject({
			opening: true,
			author: { id: alice.userId, displayName: 'Alice' },
		})

		core = await env.restart()

		// Refuses a second search provider while the first is installed, then accepts it once free.
		await expectStartFail(harness, SecondSearchPlugin)

		await harness.runtime.stop('test-fake-search')
		await harness.runtime.start('test-second-search')
		expect(core.searchAvailable()).toBe(true)

		await harness.runtime.stop('test-second-search')
		expect(core.searchAvailable()).toBe(false)
		harness.register(BrokenSearchPlugin)
		await harness.runtime.start('test-broken-search')
		expect(await codeOf(core.search(GUEST, { query: '乒乓' }))).toBe('unavailable')
	})
})

describe('category access', () => {
	it('lets a category say who sees it, starts threads and replies in it', async () => {
		await using env = await startCore()
		const { harness, core: initialCore } = env
		let core = initialCore
		harness.register(InboxChannelPlugin)
		await harness.runtime.start('test-inbox-channel')
		const { admin, alice, bob, category } = await seed(core)

		// Posting never asks for less than seeing: hidden means closed.
		const staff = (await core.createCategory(admin, { name: 'Staff' })).unwrap()
		await restrict(core, admin, staff.id, { view: 'moderator' })
		expect(
			await codeOf(core.createThread(alice, { categoryId: staff.id, title: 'Hi', body: 'x' })),
		).toBe('not_found')
		expect((await core.listCategories(alice)).map((item) => item.id)).not.toContain(staff.id)
		const seen = (await core.listCategories(admin)).find((item) => item.id === staff.id)
		expect(seen?.can).toEqual({ createThread: true, reply: true })

		// Announcements: only admins start threads, members still reply.
		const news = category
		await restrict(core, admin, news.id, { post: 'admin' })
		expect((await core.listCategories(alice)).find((item) => item.id === news.id)?.can).toEqual({
			createThread: false,
			reply: true,
		})
		expect(
			await codeOf(core.createThread(alice, { categoryId: news.id, title: 'Mine', body: 'x' })),
		).toBe('forbidden')
		const notice = (
			await core.createThread(admin, { categoryId: news.id, title: 'Notice', body: 'read me' })
		).unwrap()
		expect((await core.listThreads(alice, news.slug)).unwrap().can.createThread).toBe(false)
		expect((await core.listThreads(admin, news.slug)).unwrap().can.createThread).toBe(true)
		;(await core.createPost(alice, { threadId: notice.id, body: 'noted' })).unwrap()

		// Replies closed to members.
		await restrict(core, admin, news.id, { reply: 'moderator' })
		expect(await codeOf(core.createPost(bob, { threadId: notice.id, body: 'me too' }))).toBe(
			'forbidden',
		)
		expect((await core.getThread(bob, notice.id)).unwrap().can.reply).toBe(false)

		// Members only: guests lose the category, its threads and their place in every list.
		await restrict(core, admin, news.id, { view: 'member' })
		expect((await core.listCategories(GUEST)).map((item) => item.id)).not.toContain(news.id)
		expect((await core.listRecentThreads(GUEST)).items.map((item) => item.id)).not.toContain(
			notice.id,
		)
		expect(await codeOf(core.getThread(GUEST, notice.id))).toBe('not_found')
		expect((await core.getThread(alice, notice.id)).unwrap().thread.title).toBe('Notice')

		// Admins only: a member who wrote there no longer sees it, nor hears about it.
		await restrict(core, admin, news.id, { view: 'admin' })
		expect(await codeOf(core.getThread(alice, notice.id))).toBe('not_found')
		inboxDeliveries.length = 0
		const reply = {
			id: '00000000-0000-4000-8000-000000000123',
			recipientId: alice.userId!,
			kind: 'thread.reply',
			title: 'Admin 回复了你',
			threadId: notice.id,
			createdAt: new Date().toISOString(),
		}
		expect(await core.deliverNotification(reply)).toEqual([])
		expect(await core.deliverNotification({ ...reply, recipientId: admin.userId! })).toEqual([
			'test.inbox',
		])

		// The grants are read again on a cold start.
		core = await env.restart()
		expect(await codeOf(core.getThread(alice, notice.id))).toBe('not_found')
		expect((await core.getThread(admin, notice.id)).unwrap().thread.title).toBe('Notice')
	})
})

describe('content i18n', () => {
	it('seeds stream category English copy, persists category/role i18n with pruning, and exposes site/footer i18n', async () => {
		await using env = await startCore()
		const { core } = env
		const { admin, alice } = await seed(core)

		// Default `stream` category migration seed has English "Notes".
		const stream = (await core.listCategories(GUEST)).find((c) => c.slug === 'stream')
		expect(stream?.i18n?.en).toEqual({
			name: 'Notes',
			description: 'Short untitled posts.',
		})

		// Category create/update prunes blank values and rejects invalid payloads.
		const created = (
			await core.createCategory(admin, {
				slug: 'qa',
				name: '问答',
				description: '提问和解答',
				i18n: {
					en: { name: ' Q&A ', description: '   ' },
				},
			})
		).unwrap()
		expect(created.i18n).toEqual({ en: { name: 'Q&A' } })

		const updated = (
			await core.updateCategory(admin, created.id, {
				i18n: { en: { name: 'Questions', description: 'Ask and answer' } },
			})
		).unwrap()
		expect(updated.i18n).toEqual({
			en: { name: 'Questions', description: 'Ask and answer' },
		})

		const badCategory = await core.createCategory(admin, {
			slug: 'bad',
			name: '坏版块',
			i18n: { en: { name: 'x'.repeat(200) } },
		})
		expect(badCategory.isErr()).toBe(true)

		// Recent threads carry category i18n.
		;(
			await core.createThread(alice, { categoryId: created.id, title: 'Hello', body: 'World' })
		).unwrap()
		const recent = await core.listRecentThreads(GUEST)
		const hit = recent.items.find((t) => t.category.id === created.id)
		expect(hit?.category.i18n).toEqual({
			en: { name: 'Questions', description: 'Ask and answer' },
		})

		// Role create/update persists and prunes i18n.
		const role = (
			await core.createRole(admin, {
				id: 'sponsor',
				name: '赞助者',
				description: '支持社区',
				i18n: { en: { name: ' Sponsor ', description: ' ' } },
			})
		).unwrap()
		expect(role.i18n).toEqual({ en: { name: 'Sponsor' } })

		const updatedRole = (
			await core.updateRole(admin, 'sponsor', {
				i18n: { en: { name: 'Backer', description: 'Supports the forum' } },
			})
		).unwrap()
		expect(updatedRole.i18n).toEqual({
			en: { name: 'Backer', description: 'Supports the forum' },
		})

		// Site config i18n is pruned and exposed on core.site().
		await env.harness.runtime.updateConfig('core', {
			site: {
				name: 'Pluxum',
				tagline: '万物皆插件',
				i18n: { en: { tagline: ' Everything is a module ', description: '   ' } },
			},
		})
		expect(core.site().i18n).toEqual({
			en: { tagline: 'Everything is a module' },
		})

		// Footer contributor i18n is preserved on core.footer().
		const stopFooter = core.registerFooterLinks({
			id: 'test-i18n-footer',
			group: '社区',
			groupI18n: { en: 'Community' },
			links: [{ label: '关于', labelI18n: { en: 'About' }, href: '/about' }],
			notes: ['版权所有'],
			notesI18n: { en: ['All rights reserved'] },
		})
		const footer = core.footer()
		expect(footer.groups.find((g) => g.title === '社区')).toMatchObject({
			title: '社区',
			titleI18n: { en: 'Community' },
			links: [{ label: '关于', labelI18n: { en: 'About' }, href: '/about' }],
		})
		expect(footer.notesI18n).toEqual({ en: ['All rights reserved'] })
		stopFooter()
	})
})
