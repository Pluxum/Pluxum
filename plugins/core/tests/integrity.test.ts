import type { ForumCorePlugin, ForumResult } from '@pluxum/core'
import { GUEST, type Principal } from '@pluxum/domain'
import { createTestRuntime } from '@pluxum/runtime/testing'
import { describe, expect, it } from 'vitest'
import { posts, threads, categories } from '../src/database.ts'
import { registerCore } from './core.ts'

async function boot() {
	const harness = await createTestRuntime()
	const running = registerCore(harness)
	await harness.runtime.start('core')
	const core = running()
	const person = async (name: string, role?: string): Promise<Principal> => {
		const user = (await core.ensureUser({ subject: `test:${name}`, displayName: name })).unwrap()
		if (role !== undefined) (await core.grantRole(user.id, role)).unwrap()
		return core.principalOf(user.id)
	}
	const admin = await person('Admin', 'admin')
	const alice = await person('Alice')
	const bob = await person('Bob')
	const category = (await core.createCategory(admin, { name: 'General' })).unwrap()
	return {
		harness,
		core,
		person,
		admin,
		alice,
		bob,
		category,
		[Symbol.asyncDispose]: () => harness.close(),
	}
}

async function keyOf(pending: Promise<ForumResult<unknown>>): Promise<string | undefined> {
	const result = await pending
	return result.isErr() ? result.error.key : 'ok'
}

const openingOf = async (core: ForumCorePlugin, viewer: Principal, ref: string) => {
	const post = (await core.getThread(viewer, ref)).unwrap().posts.items[0]
	if (!post) throw new Error('no opening post')
	return post
}

/** Lets members post anonymously; `categories` lists the slugs where everyone does. */
const policy = (...slugs: string[]) => ({
	allowsOptIn: () => true,
	category: (slug: string) => slugs.includes(slug),
})

describe('anonymous threads', () => {
	it('names nobody on any public read, with or without the plugin that masks them', async () => {
		await using env = await boot()
		const { core, admin, alice, bob, category } = env
		const withdraw = core.registerAnonymityPolicy(policy())
		const thread = (
			await core.createThread(alice, {
				categoryId: category.id,
				title: '树洞',
				body: 'secret one',
				anonymous: true,
			})
		).unwrap()
		const named = (
			await core.createThread(alice, { categoryId: category.id, title: 'Named', body: 'x' })
		).unwrap()
		const reply = (await core.createPost(bob, { threadId: thread.id, body: 'reply' })).unwrap()
		;(await core.updatePost(bob, reply.id, { body: 'reply 2' })).unwrap()
		withdraw()

		core.registerSearchProvider({
			id: 'test.search',
			search: ({ categoryIds, page }) =>
				Promise.resolve({
					total: 1,
					items:
						page > 1
							? []
							: [
									{
										postId: reply.id,
										threadId: thread.id,
										categoryId: categoryIds[0] ?? '',
										authorId: bob.userId ?? '',
										opening: false,
										title: '树洞',
										snippetHtml: 'reply',
										createdAt: reply.createdAt,
									},
								],
				}),
		})
		const opening = await openingOf(core, GUEST, thread.ref)
		const reads = {
			recent: await core.listRecentThreads(GUEST),
			category: (await core.listThreads(GUEST, category.slug)).unwrap(),
			thread: (await core.getThread(GUEST, thread.ref)).unwrap(),
			history: (await core.getPostHistory(GUEST, opening.id)).unwrap(),
			edited: (await core.getPostHistory(GUEST, reply.id)).unwrap(),
			since: (await core.listPostsSince(GUEST, thread.ref, 0)).unwrap(),
		}
		for (const [name, dto] of Object.entries(reads)) {
			const anonymousPart = JSON.stringify(dto, (_, value: unknown) =>
				typeof value === 'object' && value !== null && 'id' in value && value.id === named.id
					? null
					: value,
			)
			const leaked = [alice, bob].filter(({ userId }) => anonymousPart.includes(String(userId)))
			expect({ name, leaked }).toEqual({ name, leaked: [] })
		}
		// The rest of the page is as it always was.
		expect(reads.recent.items.find((item) => item.id === named.id)?.author.id).toBe(alice.userId)
		expect(reads.edited.versions.map((version) => version.body)).toEqual(['reply', 'reply 2'])

		// Counting does not name them either.
		const found = (
			await core.search(GUEST, { query: 'reply', authorId: bob.userId ?? '' })
		).unwrap()
		expect(found).toMatchObject({ items: [], total: 0 })
		expect((await core.communityPulse(GUEST)).activeMembers).toMatchObject([
			{ user: { id: alice.userId }, posts: 1 },
		])
		expect(await core.userActivityStats(alice.userId ?? '')).toMatchObject({
			postCount: 1,
			threadCount: 1,
		})
		expect(await core.postIdsByAuthor(bob.userId ?? '')).toEqual([])
		expect((await core.listIndexablePosts()).map((post) => post.threadId)).toEqual([named.id])
		expect(await core.postSnapshot(reply.id)).toMatchObject({ anonymous: true })

		// A moderator's edit is saved and answered while nobody can mask it.
		const edited = (await core.updatePost(admin, reply.id, { body: 'reply 3' })).unwrap()
		expect(edited.author.id).not.toBe(bob.userId)
	})

	it('keeps an anonymous category anonymous while the plugin is away or the slug changes', async () => {
		await using env = await boot()
		const { core, admin, alice, category } = env
		const post = () => core.createThread(alice, { categoryId: category.id, title: 'T', body: 'x' })
		await core.protectThreads([], [category.slug])
		expect(await keyOf(post())).toBe('anonymous.unavailable')
		expect(await keyOf(core.updateCategory(admin, category.id, { slug: 'renamed' }))).toBe(
			'category.slug_anonymous',
		)
		core.registerAnonymityPolicy(policy(category.slug))
		const thread = (await post()).unwrap()
		expect((await core.anonymousThreadIds([thread.id])).size).toBe(1)

		// Marking single threads leaves the categories alone; an empty list clears them.
		await core.protectThreads([thread.id])
		expect(await keyOf(core.updateCategory(admin, category.id, { slug: 'renamed' }))).toBe(
			'category.slug_anonymous',
		)
		await core.protectThreads([], [])
		expect(await keyOf(core.updateCategory(admin, category.id, { slug: 'renamed' }))).toBe('ok')
	})
})

describe('post history', () => {
	it('lets the author or a moderator withdraw a version, and only a moderator undo the latter', async () => {
		await using env = await boot()
		const { core, admin, alice, bob, category } = env
		const thread = (
			await core.createThread(alice, { categoryId: category.id, title: 'T', body: 'phone 123' })
		).unwrap()
		const { id } = await openingOf(core, alice, thread.ref)
		;(await core.updatePost(alice, id, { body: 'no phone' })).unwrap()
		const first = async (viewer: Principal) =>
			(await core.getPostHistory(viewer, id)).unwrap().versions[0]
		const revision = (await first(alice))?.revisionId ?? ''

		expect(await first(bob)).toMatchObject({ body: 'phone 123', hidden: false, canHide: false })
		expect(await keyOf(core.hidePostVersion(bob, id, revision, true))).toBe('permission.denied')
		;(await core.hidePostVersion(alice, id, revision, true)).unwrap()
		expect(await first(GUEST)).toMatchObject({ body: '', hidden: true })
		expect(await first(admin)).toMatchObject({ body: 'phone 123', hidden: true })
		;(await core.hidePostVersion(admin, id, revision, true)).unwrap()
		expect((await first(alice))?.canHide).toBe(false)
		expect(await keyOf(core.hidePostVersion(alice, id, revision, false))).toBe('permission.denied')
		;(await core.hidePostVersion(admin, id, revision, false)).unwrap()
		expect(await first(GUEST)).toMatchObject({ body: 'phone 123', hidden: false })
	})

	it('refuses an edit that started from an older version', async () => {
		await using env = await boot()
		const { core, admin, alice, category } = env
		const thread = (
			await core.createThread(alice, { categoryId: category.id, title: 'T', body: 'v1' })
		).unwrap()
		const { id, editedAt } = await openingOf(core, alice, thread.ref)
		const second = (
			await core.updatePost(admin, id, { body: 'v2', baseEditedAt: editedAt })
		).unwrap()
		expect(await keyOf(core.updatePost(alice, id, { body: 'v3', baseEditedAt: editedAt }))).toBe(
			'post.edited_meanwhile',
		)
		expect(
			await keyOf(core.updatePost(alice, id, { body: 'v3', baseEditedAt: second.editedAt })),
		).toBe('ok')
		expect(await keyOf(core.updatePost(alice, id, { body: 'v4' }))).toBe('ok')
	})
})

const ids = async (list: Promise<ReadonlyArray<{ id: string }>>) => (await list).map(({ id }) => id)

describe('search results', () => {
	it('shows what a hit is now, and drops what the reader may no longer see', async () => {
		await using env = await boot()
		const { core, admin, alice, bob, category } = env
		const staff = (await core.createCategory(admin, { name: 'Staff' })).unwrap()
		for (const roleId of ['guest', 'member']) {
			// oxlint-disable-next-line no-await-in-loop -- one role at a time.
			const granted = await core.setRoleGrant(admin, roleId, {
				node: 'category.view',
				categoryId: staff.id,
				value: false,
			})
			granted.unwrap()
		}
		;(
			await core.setRoleGrant(admin, 'admin', {
				node: 'category.view',
				categoryId: staff.id,
				value: true,
			})
		).unwrap()
		const thread = (
			await core.createThread(alice, { categoryId: category.id, title: 'T', body: 'x' })
		).unwrap()
		const replies = await Promise.all(
			['one', 'two'].map(async (body) =>
				(await core.createPost(bob, { threadId: thread.id, body })).unwrap(),
			),
		)
		const items = replies.map((reply) => ({
			postId: reply.id,
			threadId: thread.id,
			categoryId: category.id,
			authorId: bob.userId ?? '',
			opening: false,
			title: 'T',
			snippetHtml: reply.body,
			createdAt: reply.createdAt,
		}))
		core.registerSearchProvider({
			id: 'test.stale',
			search: () => Promise.resolve({ total: 2, items }),
		})
		const search = async (viewer: Principal) => (await core.search(viewer, { query: 'x' })).unwrap()
		expect(await search(GUEST)).toMatchObject({ total: 2 })
		;(await core.deletePost(bob, replies[0]?.id ?? '')).unwrap()
		expect(await search(GUEST)).toMatchObject({ total: 1, items: [{ postId: replies[1]?.id }] })
		;(await core.updateThread(admin, thread.id, { categoryId: staff.id })).unwrap()
		expect(await search(GUEST)).toMatchObject({ total: 0, items: [] })
		expect(await search(admin)).toMatchObject({ total: 1, items: [{ categoryId: staff.id }] })
	})
})

describe('moving a thread', () => {
	it('needs the right to post at the target, and leaves the pin behind', async () => {
		await using env = await boot()
		const { core, admin, alice, person, category } = env
		const news = (await core.createCategory(admin, { name: 'News' })).unwrap()
		const open = (await core.createCategory(admin, { name: 'Open' })).unwrap()
		;(
			await core.setRoleGrant(admin, 'member', {
				node: 'thread.create',
				categoryId: news.id,
				value: false,
			})
		).unwrap()
		const local = await person('Local')
		;(await core.assignRole(admin, local.userId ?? '', 'moderator', null, category.id)).unwrap()
		const moderator = await core.principalOf(local.userId)
		const thread = (
			await core.createThread(alice, { categoryId: category.id, title: 'T', body: 'x' })
		).unwrap()
		;(await core.updateThread(moderator, thread.id, { pinned: true })).unwrap()
		expect(await keyOf(core.updateThread(moderator, thread.id, { categoryId: news.id }))).toBe(
			'permission.denied',
		)
		const moved = (await core.updateThread(moderator, thread.id, { categoryId: open.id })).unwrap()
		expect(moved).toMatchObject({ categoryId: open.id, pinned: false })
		expect(
			(await core.listCategories(GUEST)).map(({ slug, threadCount, postCount }) => [
				slug,
				threadCount,
				postCount,
			]),
		).toEqual(
			expect.arrayContaining([
				['general', 0, 0],
				['open', 1, 1],
			]),
		)
	})

	it('is up to moderators when more people can read the target', async () => {
		await using env = await boot()
		const { core, admin, alice, category } = env
		const members = (await core.createCategory(admin, { name: 'Members' })).unwrap()
		;(
			await core.setRoleGrant(admin, 'guest', {
				node: 'category.view',
				categoryId: members.id,
				value: false,
			})
		).unwrap()
		const thread = (
			await core.createThread(alice, { categoryId: members.id, title: 'T', body: 'x' })
		).unwrap()
		const move = (by: Principal) => core.updateThread(by, thread.id, { categoryId: category.id })
		expect(await keyOf(move(alice))).toBe('thread.move_exposes')
		expect(await keyOf(move(admin))).toBe('ok')
	})
})

describe('counters', () => {
	it('recounts what is off and says how much was', async () => {
		await using env = await boot()
		const { core, alice, bob, category } = env
		const thread = (
			await core.createThread(alice, { categoryId: category.id, title: 'T', body: 'x' })
		).unwrap()
		;(await core.createPost(bob, { threadId: thread.id, body: 'one' })).unwrap()
		const gone = (await core.createPost(bob, { threadId: thread.id, body: 'two' })).unwrap()
		;(await core.deletePost(bob, gone.id)).unwrap()
		expect(await core.recountTotals()).toEqual({ threads: 0, categories: 0 })
		const db = core.ctx.db
		await db.transaction(async (tx) => {
			await tx.update(threads).set({ replyCount: 7 })
			await tx.update(categories).set({ postCount: -3 })
			await tx.update(posts).set({ body: 'x' })
		})
		expect(await core.recountTotals()).toEqual({ threads: 1, categories: 2 })
		const [after] = await core
			.listCategories(GUEST)
			.then((list) => list.filter(({ id }) => id === category.id))
		expect(after).toMatchObject({ threadCount: 1, postCount: 2 })
		expect((await core.getThread(GUEST, thread.ref)).unwrap().thread.replyCount).toBe(1)
	})
})

describe('categories in admin', () => {
	it('lists the ones hidden from the admin, and moves boards in one step', async () => {
		await using env = await boot()
		const { core, admin, alice, category } = env
		const second = (await core.createCategory(admin, { name: 'Second', position: 5 })).unwrap()
		;(
			await core.setRoleGrant(admin, 'member', {
				node: 'category.view',
				categoryId: second.id,
				value: false,
			})
		).unwrap()
		expect(await ids(core.listCategories(admin))).not.toContain(second.id)
		expect(await ids(core.manageableCategories(admin))).toContain(second.id)
		expect(await ids(core.manageableCategories(alice))).not.toContain(second.id)

		const boards = async () =>
			(await core.manageableCategories(admin))
				.filter(({ kind }) => kind === 'board')
				.map(({ id, position }) => [id, position])
		;(await core.moveCategory(admin, second.id, 'up')).unwrap()
		expect(await boards()).toEqual([
			[second.id, 10],
			[category.id, 20],
		])
		;(await core.moveCategory(admin, second.id, 'up')).unwrap()
		;(await core.moveCategory(admin, second.id, 'down')).unwrap()
		expect((await boards()).map(([id]) => id)).toEqual([category.id, second.id])
		expect(await keyOf(core.moveCategory(alice, second.id, 'up'))).toBe('permission.denied')
	})
})

describe('removing an account', () => {
	it('keeps the last lasting admin and tries a failing handler again', async () => {
		await using env = await boot()
		const { core, admin, alice, person } = env
		expect(await keyOf(core.removeUser(admin.userId ?? ''))).toBe('role.last_admin')
		await person('Second', 'admin')
		expect(await keyOf(core.removeUser(admin.userId ?? ''))).toBe('ok')

		let calls = 0
		core.registerUserRemoval({
			id: 'test.flaky',
			remove: async () => {
				calls += 1
				if (calls === 1) throw new Error('try again')
			},
		})
		expect(await keyOf(core.removeUser(alice.userId ?? ''))).toBe('ok')
		expect(calls).toBe(2)
	})
})

describe('out-of-range input', () => {
	it('is refused before it reaches the database', async () => {
		await using env = await boot()
		const { core, admin, alice, category } = env
		const thread = (
			await core.createThread(alice, { categoryId: category.id, title: 'T', body: 'x' })
		).unwrap()
		expect(await keyOf(core.locateFloor(GUEST, thread.ref, 99_999_999_999))).toBe(
			'entity.not_found',
		)
		expect(await keyOf(core.activitySince(GUEST, { since: '0000-01-01T00:00Z' }))).toBe(
			'request.invalid',
		)
		expect(await keyOf(core.updateCategory(admin, category.id, { position: 3e9 }))).toBe(
			'position.not_integer',
		)
	})
})

describe('long polls', () => {
	it('hold a bounded number for one source', async () => {
		await using env = await boot()
		const { core } = env
		const query = { since: new Date().toISOString() }
		const stop = new AbortController()
		const wait = { known: 0, waitMs: 5_000, signal: stop.signal, source: 'address:192.0.2.1' }
		const held = Array.from({ length: 50 }, () => core.awaitActivity(GUEST, query, wait))
		await new Promise((resolve) => setTimeout(resolve, 50))
		const started = Date.now()
		await core.awaitActivity(GUEST, query, wait)
		expect(Date.now() - started).toBeLessThan(2_000)
		stop.abort()
		await Promise.all(held)
	})
})
