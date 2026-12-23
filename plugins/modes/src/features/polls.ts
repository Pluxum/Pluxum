import type { ForumResult, PostAfterWriteEvent } from '@pluxum/core'
import { failure, isEntityId, type Principal } from '@pluxum/domain'
import { Result } from 'better-result'
import { and, asc, count, countDistinct, desc, eq, inArray } from 'drizzle-orm'
import { z } from 'zod'
import { pollOptions, polls, pollVotes } from '../database.ts'
import { Feature } from './feature.ts'

/** The extension's ID: the key of its data in `ext` and its segment of the ext ingress. */
export const POLLS_EXT_ID = 'forum-polls'
export const POLLS_POST_HOOK_ID = 'forum-polls.sync'

export const OPTIONS_MIN = 2
export const OPTIONS_MAX = 10
export const OPTION_MAX = 50
export const QUESTION_MAX = 100
/** A poll can be added to a thread this long after it was started, by its author only. */
export const CREATE_WINDOW_MINUTES = 10
/** The latest a poll may close, counted from when it is made. */
export const DEADLINE_MAX_DAYS = 30
/** How many voters of one option `voters` lists. */
export const VOTERS_PAGE = 100

/** A poll as a post's `ext['forum-polls']` holds it, for the reader. */
export const PollDto = z.object({
	question: z.string(),
	multiple: z.boolean(),
	publicVoters: z.boolean(),
	closesAt: z.string().nullable(),
	closed: z.boolean(),
	options: z.array(z.object({ text: z.string(), votes: z.number().int().min(0) })),
	/** How many people voted. */
	voters: z.number().int().min(0),
	/** The options the reader chose, by position. */
	mine: z.array(z.number().int().min(0)),
})
export type PollDto = z.infer<typeof PollDto>

/**
 * What a thread's `ext['forum-polls']` holds: whether its poll still takes votes, for lists, and
 * on an anonymous thread whether the viewer may add one as the author they are not shown as.
 */
export type ThreadPoll = Readonly<{ open?: boolean; canCreate?: true }>

const CREATE_RATE = { limit: 10, windowSeconds: 60 } as const
const VOTE_RATE = { limit: 30, windowSeconds: 60 } as const

const Id = z.string().max(64)
const CreateInput = z.object({
	threadId: Id,
	question: z
		.string()
		.max(QUESTION_MAX * 4)
		.optional(),
	options: z.array(z.string().max(OPTION_MAX * 4)).max(OPTIONS_MAX * 2),
	multiple: z.boolean().optional(),
	publicVoters: z.boolean().optional(),
	/** An ISO instant, or left out for a poll that never closes. */
	closesAt: z.string().max(40).optional(),
})
export type CreatePollInput = z.infer<typeof CreateInput>
const VoteInput = z.object({
	threadId: Id,
	/** The positions chosen; empty takes the vote back. */
	choices: z.array(z.number().int().min(0)).max(OPTIONS_MAX),
})
// GET inputs arrive as query strings.
const VotersInput = z.object({ threadId: Id, option: z.string().max(3) })
const Voter = z.object({ id: z.string(), handle: z.string(), displayName: z.string() })
const Voters = z.object({ items: z.array(Voter), total: z.number().int().min(0) })

type PollRow = typeof polls.$inferSelect

const notFound = () => Result.err(failure('not_found', 'entity.not_found', { entity: 'poll' }))

/** Collapsed spaces, trimmed. */
const tidy = (text: string) => text.replaceAll(/\s+/gu, ' ').trim()
const length = (text: string) => Array.from(text).length

/**
 * Polls (投票) on a thread's opening post, topic or note. The author adds one within
 * `CREATE_WINDOW_MINUTES` of starting the thread (the composer does it right after posting):
 * one or several choices, an optional closing time, voters public or not. Members can change or
 * take back their vote until it closes.
 *
 * Contributes:
 * - `entityExtensions`: the poll on its post (`post`), and on its thread whether it is open
 *   (`thread`), for a tag in lists;
 * - `uiSlots`: the poll under the opening post (`post.footer`), 「投票」 in the composer of a new
 *   thread (`composer.toolbar`), 「添加投票」 in the opening post's menu (`post.actions`) and a
 *   tag beside the thread's markers (`thread.badges`);
 * - `extActions` `POST /api/forum/ext/forum-polls/create`, `POST …/vote`, `GET …/voters`;
 * - `postHooks` (`forum-polls.sync`): a deleted thread takes its poll with it.
 */
export class PollsFeature extends Feature {
	override start(): void {
		this.forum.registerUserRemoval({
			id: `${POLLS_EXT_ID}.removal`,
			remove: async ({ userId, ghostId }) => {
				await this.db.transaction(async (tx) => {
					await tx.delete(pollVotes).where(eq(pollVotes.userId, userId))
					await tx.update(polls).set({ authorId: ghostId }).where(eq(polls.authorId, userId))
				})
			},
		})
		this.forum.registerPermissions({
			id: POLLS_EXT_ID,
			label: '投票',
			nodes: [
				{
					node: 'polls.create',
					label: '发起投票',
					description: '在自己发布的主题或动态上附加投票',
					default: 'member',
					contextual: true,
				},
				{
					node: 'polls.vote',
					label: '参与投票',
					description: '在投票帖中选择或修改选项',
					default: 'member',
					contextual: true,
				},
			],
		})
		this.forum.registerEntityExtension({
			id: POLLS_EXT_ID,
			entity: 'post',
			load: (postIds, viewer) => this.pollsOfPosts(postIds, viewer),
		})
		this.forum.registerEntityExtension({
			id: POLLS_EXT_ID,
			entity: 'thread',
			load: (threadIds, viewer) => this.threadPolls(threadIds, viewer),
		})
		this.forum.registerUiSlots({
			id: POLLS_EXT_ID,
			slots: ['post.footer', 'composer.toolbar', 'post.actions', 'thread.badges'],
		})
		this.forum.registerPostHook({
			id: POLLS_POST_HOOK_ID,
			afterWrite: (event) => this.sync(event),
		})
		this.api.registerExtAction({
			extId: POLLS_EXT_ID,
			action: 'create',
			method: 'POST',
			login: true,
			rate: CREATE_RATE,
			input: CreateInput,
			output: PollDto,
			handle: ({ principal, input }) => this.create(principal, input),
		})
		this.api.registerExtAction({
			extId: POLLS_EXT_ID,
			action: 'vote',
			method: 'POST',
			login: true,
			rate: VOTE_RATE,
			input: VoteInput,
			output: PollDto,
			handle: ({ principal, input }) => this.vote(principal, input.threadId, input.choices),
		})
		this.api.registerExtAction({
			extId: POLLS_EXT_ID,
			action: 'voters',
			method: 'GET',
			login: false,
			input: VotersInput,
			output: Voters,
			handle: ({ principal, input }) =>
				this.voters(principal, input.threadId, Number.parseInt(input.option, 10)),
		})
	}

	/** Each poll as `viewer` sees it: counts per option, how many voted, what they chose. */
	private async dtosOf(rows: readonly PollRow[], viewer: Principal): Promise<Map<string, PollDto>> {
		if (rows.length === 0) return new Map()
		const threadIds = rows.map((row) => row.threadId)
		// Voters of a poll in an anonymous thread stay hidden: the author may be among them.
		const anonymous = await this.forum.anonymousThreadIds(threadIds)
		const [options, tallies, voters, mine] = await Promise.all([
			this.db
				.select()
				.from(pollOptions)
				.where(inArray(pollOptions.threadId, threadIds))
				.orderBy(asc(pollOptions.position)),
			this.db
				.select({ threadId: pollVotes.threadId, position: pollVotes.position, value: count() })
				.from(pollVotes)
				.where(inArray(pollVotes.threadId, threadIds))
				.groupBy(pollVotes.threadId, pollVotes.position),
			this.db
				.select({ threadId: pollVotes.threadId, value: countDistinct(pollVotes.userId) })
				.from(pollVotes)
				.where(inArray(pollVotes.threadId, threadIds))
				.groupBy(pollVotes.threadId),
			viewer.userId === null
				? Promise.resolve([])
				: this.db
						.select({ threadId: pollVotes.threadId, position: pollVotes.position })
						.from(pollVotes)
						.where(
							and(inArray(pollVotes.threadId, threadIds), eq(pollVotes.userId, viewer.userId)),
						),
		])
		const now = Date.now()
		return new Map(
			rows.map((row) => {
				const votesOf = (position: number) =>
					tallies.find((tally) => tally.threadId === row.threadId && tally.position === position)
						?.value ?? 0
				const dto: PollDto = {
					question: row.question,
					multiple: row.multiple,
					publicVoters: row.publicVoters && !anonymous.has(row.threadId),
					closesAt: row.closesAt?.toISOString() ?? null,
					closed: row.closesAt !== null && row.closesAt.getTime() <= now,
					options: options
						.filter((option) => option.threadId === row.threadId)
						.map((option) => ({ text: option.text, votes: votesOf(option.position) })),
					voters: voters.find((entry) => entry.threadId === row.threadId)?.value ?? 0,
					mine: mine
						.filter((vote) => vote.threadId === row.threadId)
						.map((vote) => vote.position)
						.toSorted((a, b) => a - b),
				}
				return [row.threadId, dto] as const
			}),
		)
	}

	/** The polls on the given posts, keyed by post ID. */
	private async pollsOfPosts(
		postIds: readonly string[],
		viewer: Principal,
	): Promise<Map<string, PollDto>> {
		const ids = postIds.filter(isEntityId)
		if (ids.length === 0) return new Map()
		const rows = await this.db.select().from(polls).where(inArray(polls.postId, ids))
		const byThread = await this.dtosOf(rows, viewer)
		return new Map(
			rows.flatMap((row) => {
				const dto = byThread.get(row.threadId)
				return dto === undefined ? [] : [[row.postId, dto] as const]
			}),
		)
	}

	/** Which of the given threads have a poll and whether it is open, or may still be given one. */
	private async threadPolls(
		threadIds: readonly string[],
		viewer: Principal,
	): Promise<Map<string, ThreadPoll>> {
		const ids = threadIds.filter(isEntityId)
		if (ids.length === 0) return new Map()
		const rows = await this.db
			.select({ threadId: polls.threadId, closesAt: polls.closesAt })
			.from(polls)
			.where(inArray(polls.threadId, ids))
		const now = Date.now()
		const out = new Map<string, ThreadPoll>(
			rows.map((row) => [
				row.threadId,
				{ open: row.closesAt === null || row.closesAt.getTime() > now },
			]),
		)
		const without = ids.filter((id) => !out.has(id))
		for (const id of await this.ownAnonymousThreads(without, viewer)) {
			out.set(id, { canCreate: true })
		}
		return out
	}

	private async pollOf(threadId: string): Promise<PollRow | null> {
		if (!isEntityId(threadId)) return null
		const [row] = await this.db.select().from(polls).where(eq(polls.threadId, threadId))
		return row ?? null
	}

	private async dtoOf(row: PollRow, viewer: Principal): Promise<ForumResult<PollDto>> {
		const dto = (await this.dtosOf([row], viewer)).get(row.threadId)
		return dto === undefined ? notFound() : Result.ok(dto)
	}

	/** Adds a poll to a thread its author started less than `CREATE_WINDOW_MINUTES` ago. */
	private async create(
		principal: Principal,
		input: CreatePollInput,
	): Promise<ForumResult<PollDto>> {
		const [thread] = await this.forum.getThreadSummaries(principal, [input.threadId])
		if (thread === undefined) {
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'thread' }))
		}
		const starter = await this.starterOf(thread.id)
		if (starter === null || starter !== principal.userId) {
			return Result.err(failure('forbidden', 'polls.not_author'))
		}
		if (!this.forum.can(principal, 'polls.create', { categoryId: thread.categoryId })) {
			return Result.err(failure('forbidden', 'permission.denied'))
		}
		if (Date.now() - Date.parse(thread.createdAt) > CREATE_WINDOW_MINUTES * 60_000) {
			return Result.err(failure('invalid', 'polls.too_late', { minutes: CREATE_WINDOW_MINUTES }))
		}
		const question = tidy(input.question ?? '')
		if (length(question) > QUESTION_MAX) {
			return Result.err(
				failure('invalid', 'field.too_long', { field: 'poll_question', max: QUESTION_MAX }),
			)
		}
		const options = input.options.map(tidy).filter((option) => option !== '')
		if (options.length < OPTIONS_MIN || options.length > OPTIONS_MAX) {
			return Result.err(failure('invalid', 'polls.options', { min: OPTIONS_MIN, max: OPTIONS_MAX }))
		}
		if (options.some((option) => length(option) > OPTION_MAX)) {
			return Result.err(
				failure('invalid', 'field.too_long', { field: 'poll_option', max: OPTION_MAX }),
			)
		}
		if (new Set(options).size !== options.length) {
			return Result.err(failure('invalid', 'polls.option_duplicate'))
		}
		let closesAt: Date | null = null
		if (input.closesAt !== undefined && input.closesAt !== '') {
			const at = Date.parse(input.closesAt)
			if (
				Number.isNaN(at) ||
				at <= Date.now() ||
				at > Date.now() + DEADLINE_MAX_DAYS * 86_400_000
			) {
				return Result.err(failure('invalid', 'polls.deadline', { days: DEADLINE_MAX_DAYS }))
			}
			closesAt = new Date(at)
		}
		const opening = await this.forum.locateFloorPost(principal, thread.ref, 1)
		if (opening.isErr()) return Result.err(opening.error)
		const created = await this.db.transaction(async (tx) => {
			const [row] = await tx
				.insert(polls)
				.values({
					threadId: thread.id,
					postId: opening.value.postId,
					authorId: starter,
					question,
					multiple: input.multiple ?? false,
					publicVoters: input.publicVoters ?? false,
					closesAt,
				})
				.onConflictDoNothing()
				.returning()
			if (row === undefined) return null
			await tx
				.insert(pollOptions)
				.values(options.map((text, position) => ({ threadId: thread.id, position, text })))
			return row
		})
		if (created === null) return Result.err(failure('conflict', 'polls.exists'))
		return this.dtoOf(created, principal)
	}

	/** Replaces the principal's vote with `choices` (none takes it back) while the poll is open. */
	private async vote(
		principal: Principal,
		threadId: string,
		choices: readonly number[],
	): Promise<ForumResult<PollDto>> {
		if (principal.userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const userId = principal.userId
		const row = await this.pollOf(threadId)
		if (row === null) return notFound()
		// The thread must still be there for this reader.
		const thread = await this.forum.locateThread(principal, row.threadId)
		if (thread.isErr()) return notFound()
		if (
			!this.forum.can(principal, 'polls.vote', { categoryId: thread.value.resource.categoryId })
		) {
			return Result.err(failure('forbidden', 'permission.denied'))
		}
		if (row.closesAt !== null && row.closesAt.getTime() <= Date.now()) {
			return Result.err(failure('invalid', 'polls.closed'))
		}
		const [options] = await this.db
			.select({ value: count() })
			.from(pollOptions)
			.where(eq(pollOptions.threadId, row.threadId))
		const optionCount = options?.value ?? 0
		const chosen = [...new Set(choices)]
		if (
			chosen.length !== choices.length ||
			chosen.some((position) => position >= optionCount) ||
			(!row.multiple && chosen.length > 1)
		) {
			return Result.err(failure('invalid', 'polls.choices'))
		}
		await this.db.transaction(async (tx) => {
			// One member's two requests must not both delete and then both insert.
			await tx
				.select({ threadId: polls.threadId })
				.from(polls)
				.where(eq(polls.threadId, row.threadId))
				.for('update')
			await tx
				.delete(pollVotes)
				.where(and(eq(pollVotes.threadId, row.threadId), eq(pollVotes.userId, userId)))
			if (chosen.length === 0) return
			await tx
				.insert(pollVotes)
				.values(chosen.map((position) => ({ threadId: row.threadId, userId, position })))
		})
		return this.dtoOf(row, principal)
	}

	/** Who chose an option of a poll whose voters are public, newest first. */
	private async voters(
		principal: Principal,
		threadId: string,
		position: number,
	): Promise<ForumResult<z.infer<typeof Voters>>> {
		const row = await this.pollOf(threadId)
		if (row === null || (await this.forum.locateThread(principal, row.threadId)).isErr()) {
			return notFound()
		}
		if (!row.publicVoters || (await this.forum.anonymousThreadIds([row.threadId])).size > 0) {
			return Result.err(failure('forbidden', 'polls.voters_hidden'))
		}
		if (!Number.isSafeInteger(position) || position < 0) return notFound()
		const where = and(eq(pollVotes.threadId, row.threadId), eq(pollVotes.position, position))
		const [[counted], found] = await Promise.all([
			this.db.select({ value: count() }).from(pollVotes).where(where),
			this.db
				.select({ userId: pollVotes.userId })
				.from(pollVotes)
				.where(where)
				.orderBy(desc(pollVotes.votedAt))
				.limit(VOTERS_PAGE),
		])
		const total = counted?.value ?? 0
		const users = await Promise.all(found.map((vote) => this.forum.getUser(vote.userId, principal)))
		const items = users
			.filter((user) => user.isOk())
			.map(({ value }) => ({ id: value.id, handle: value.handle, displayName: value.displayName }))
		return Result.ok({ items, total })
	}

	private async sync(event: PostAfterWriteEvent): Promise<void> {
		if (event.kind !== 'thread.deleted') return
		await this.db.transaction(async (tx) => {
			await tx.delete(pollVotes).where(eq(pollVotes.threadId, event.threadId))
			await tx.delete(pollOptions).where(eq(pollOptions.threadId, event.threadId))
			await tx.delete(polls).where(eq(polls.threadId, event.threadId))
		})
	}
}
