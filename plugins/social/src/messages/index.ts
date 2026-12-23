import type { ForumApiService, ForumResult, ReportableMessage } from '@pluxum/core'
import type { ForumApi } from '@pluxum/core/types'
import {
	failure,
	isEntityId,
	noticeDetail,
	noticeFields,
	placeholderUser,
	rateSubject,
	type Principal,
	type UserDto,
} from '@pluxum/domain'
import { definePlugin, deterministicUuid, type PluginDatabase } from '@pluxum/sdk'
import { Result } from 'better-result'
import { and, asc, count, desc, eq, gt, inArray, lt, max, ne, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import {
	blocks,
	conversations,
	members,
	messages,
	messageSettings,
	messagesTables,
	type MessagesTables,
} from './database.ts'
import { migrationsDir } from '../migrations.ts'
import { MessageHub, Presence, RateWindow } from './hub.ts'

export { messagesSchema, messagesTables, type MessagesTables } from './database.ts'
export { MessageHub, Presence, RateWindow } from './hub.ts'

/** `src/` and `dist/` sit at the same depth, so one path serves both. */
export const MESSAGES_MIGRATIONS_DIR = migrationsDir('messages')

/** The extension's ID: its segment of the ext ingress and its UI slot key. */
export const MESSAGES_EXT_ID = 'forum-messages'

export const MESSAGE_BODY_MAX = 2000
export const GROUP_MEMBERS_MAX = 20
export const GROUP_TITLE_MAX = 40
/** Messages per page of a conversation. */
export const MESSAGE_PAGE = 50
/** Conversations the list shows, newest activity first. */
export const CONVERSATION_LIST_MAX = 100
/** The longest a poll waits for the next message, in seconds. */
export const POLL_WAIT_MAX = 25

const UserRef = z.object({
	id: z.string(),
	handle: z.string(),
	displayName: z.string(),
	ext: z.record(z.string(), z.unknown()).optional(),
})
type UserRef = z.infer<typeof UserRef>

export const MessageDto = z.object({
	id: z.string(),
	seq: z.number().int(),
	conversationId: z.string(),
	author: UserRef,
	body: z.string(),
	createdAt: z.string(),
})
export type MessageDto = z.infer<typeof MessageDto>

export const ConversationDto = z.object({
	id: z.string(),
	kind: z.enum(['direct', 'group']),
	/** A group's name; empty for a direct conversation (clients show the other person). */
	title: z.string(),
	ownerId: z.string(),
	members: z.array(UserRef),
	lastMessage: MessageDto.nullable(),
	/** Messages from others the viewer has not seen. */
	unread: z.number().int().min(0),
	/** The newest message's time, or when the conversation started. */
	updatedAt: z.string(),
})
export type ConversationDto = z.infer<typeof ConversationDto>

const ConversationList = z.object({
	items: z.array(ConversationDto),
	unread: z.number().int().min(0),
})
const ConversationDetail = z.object({
	conversation: ConversationDto,
	/** Oldest first. */
	messages: z.array(MessageDto),
	hasMore: z.boolean(),
})
const PollResult = z.object({
	/** The newest `seq` the viewer can see: the next poll's `since`. */
	seq: z.number().int(),
	/** New messages of the conversation the viewer has open, oldest first. */
	messages: z.array(MessageDto),
	/** Whether anything arrived in any conversation since `since`. */
	changed: z.boolean(),
	unread: z.number().int().min(0),
})
type PollResult = z.infer<typeof PollResult>

const Allow = z.enum(['everyone', 'following', 'nobody'])
export type Allow = z.infer<typeof Allow>
const MessageSettings = z.object({ allow: Allow })

const Id = z.string().max(64)
const Seq = z.number().int().min(0)
/** A sequence number in a query string. */
const SeqQuery = z.string().regex(/^[0-9]{1,15}$/)
const Started = z.object({ id: z.string() })

/** A UUID (version 8, name-based) for the notice of one unread streak in one conversation. */
export function messageNoticeId(
	conversationId: string,
	recipientId: string,
	readSeq: number,
): string {
	return deterministicUuid(`message:${conversationId}:${recipientId}:${readSeq}`)
}

function directKeyOf(a: string, b: string): string {
	return a < b ? `${a}:${b}` : `${b}:${a}`
}

/** Lets its holders start a conversation with anyone, whatever the target's setting says. */
const CONTACT_ANYONE = 'messages.contact-anyone'
/** Lets its holders start conversations and send private messages. */
const SEND_NODE = 'messages.send'
/** Lets its holders rename groups and manage group membership. */
const MANAGE_NODE = 'messages.manage'

const userRef = (user: UserDto): UserRef => ({
	id: user.id,
	handle: user.handle,
	displayName: user.displayName,
	...(user.ext === undefined ? {} : { ext: user.ext }),
})

type MessageRow = Readonly<{
	id: string
	seq: number
	conversationId: string
	authorId: string
	body: string
	createdAt: Date
}>

const messageColumns = {
	id: messages.id,
	seq: messages.seq,
	conversationId: messages.conversationId,
	authorId: messages.authorId,
	body: messages.body,
	createdAt: messages.createdAt,
}

/**
 * Private messages: conversations between two members, and small groups (up to
 * `GROUP_MEMBERS_MAX` people) with a name and an owner. An open conversation updates live through
 * a long poll; a member who is not looking at a conversation gets one notice per unread streak
 * (in the inbox, by mail and push, as their settings say). Each member chooses who may start a
 * conversation with them: everyone, people they follow, or nobody (moderators always may).
 * Contributes:
 * - `extActions` under `/api/forum/ext/forum-messages`: `list`, `get`, `poll`, `start`, `group`,
 *   `send`, `read`, `leave`, `members`, `rename`, `settings`, `preference`;
 * - `uiSlots`: the inbox button in `shell.actions`, 「私信」 in `user.header` and the setting in
 *   `user.profile.tabs`.
 *
 * Stopping it hides messaging; the conversations stay stored and return with it.
 */
export class ForumMessagesPlugin extends definePlugin({
	id: 'messages',
	inject: ['forum', 'api'],
	database: messagesTables,
}) {
	private readonly hub = new MessageHub(5000)
	private readonly presence = new Presence()
	private readonly sendRate = new RateWindow(30, 60_000)
	private readonly startRate = new RateWindow(20, 3600_000)

	override setup(): void {
		const forum: ForumApi = this.forum
		const api: ForumApiService = this.api

		this.ctx.onDispose(() => this.hub.close())
		forum.registerPermissions({
			id: MESSAGES_EXT_ID,
			label: '私信',
			nodes: [
				{
					node: SEND_NODE,
					label: '发送私信',
					description: '发起会话和发送私信消息',
					default: 'member',
					contextual: false,
				},
				{
					node: MANAGE_NODE,
					label: '管理群聊',
					description: '重命名群聊以及添加或移除群成员',
					default: 'member',
					contextual: false,
				},
				{
					node: CONTACT_ANYONE,
					label: '私信任何人',
					description: '不受对方「谁能私信我」设置的限制',
					default: 'moderator',
				},
			],
		})
		forum.registerUserRemoval({
			id: `${MESSAGES_EXT_ID}.removal`,
			remove: ({ userId, ghostId }) => this.removeUser(userId, ghostId),
		})
		this.ctx.onDispose(
			forum.registerMessageLookup((principal, messageId) =>
				this.lookupReportableMessage(principal, messageId),
			),
		)
		forum.registerUiSlots({
			id: MESSAGES_EXT_ID,
			slots: ['shell.actions', 'user.header', 'user.profile.tabs'],
		})

		const extId = MESSAGES_EXT_ID
		api.registerExtAction({
			extId,
			action: 'list',
			method: 'GET',
			login: true,
			input: z.object({}),
			output: ConversationList,
			handle: ({ principal }) => this.list(principal),
		})
		api.registerExtAction({
			extId,
			action: 'get',
			method: 'GET',
			login: true,
			input: z.object({ id: Id, before: SeqQuery.optional() }),
			output: ConversationDetail,
			handle: ({ principal, input }) =>
				this.get(
					principal,
					input.id,
					input.before === undefined ? undefined : Number(input.before),
				),
		})
		api.registerExtAction({
			extId,
			action: 'poll',
			method: 'GET',
			login: true,
			input: z.object({
				since: SeqQuery,
				conversation: Id.optional(),
				conversationSince: SeqQuery.optional(),
				wait: z
					.string()
					.regex(/^[0-9]{1,2}$/)
					.optional(),
			}),
			output: PollResult,
			handle: ({ principal, input }) =>
				this.poll(
					principal,
					Number(input.since),
					input.conversation,
					Math.min(POLL_WAIT_MAX, Number(input.wait ?? 0)),
					input.conversationSince === undefined ? undefined : Number(input.conversationSince),
				),
		})
		api.registerExtAction({
			extId,
			action: 'start',
			method: 'POST',
			login: true,
			input: z.object({ userId: Id }),
			output: Started,
			handle: ({ principal, input }) => this.start(principal, input.userId),
		})
		api.registerExtAction({
			extId,
			action: 'group',
			method: 'POST',
			login: true,
			input: z.object({
				title: z.string().max(200),
				memberIds: z.array(Id).max(GROUP_MEMBERS_MAX * 2),
			}),
			output: Started,
			handle: ({ principal, input }) => this.group(principal, input.title, input.memberIds),
		})
		api.registerExtAction({
			extId,
			action: 'send',
			method: 'POST',
			login: true,
			input: z.object({
				conversationId: Id,
				body: z.string().max(MESSAGE_BODY_MAX * 2),
			}),
			output: MessageDto,
			handle: ({ principal, input }) => this.send(principal, input.conversationId, input.body),
		})
		api.registerExtAction({
			extId,
			action: 'read',
			method: 'POST',
			login: true,
			input: z.object({ conversationId: Id, seq: Seq }),
			output: z.object({ unread: z.number().int().min(0) }),
			handle: ({ principal, input }) => this.read(principal, input.conversationId, input.seq),
		})
		api.registerExtAction({
			extId,
			action: 'leave',
			method: 'POST',
			login: true,
			input: z.object({ conversationId: Id }),
			output: z.object({ left: z.boolean() }),
			handle: ({ principal, input }) => this.leave(principal, input.conversationId),
		})
		api.registerExtAction({
			extId,
			action: 'members',
			method: 'POST',
			login: true,
			input: z.object({
				conversationId: Id,
				add: z.array(Id).max(GROUP_MEMBERS_MAX).optional(),
				remove: z.array(Id).max(GROUP_MEMBERS_MAX).optional(),
			}),
			output: ConversationDto,
			handle: ({ principal, input }) =>
				this.changeMembers(principal, input.conversationId, input.add ?? [], input.remove ?? []),
		})
		api.registerExtAction({
			extId,
			action: 'rename',
			method: 'POST',
			login: true,
			input: z.object({ conversationId: Id, title: z.string().max(200) }),
			output: ConversationDto,
			handle: ({ principal, input }) => this.rename(principal, input.conversationId, input.title),
		})
		api.registerExtAction({
			extId,
			action: 'settings',
			method: 'GET',
			login: true,
			input: z.object({}),
			output: MessageSettings,
			handle: async ({ principal }) => {
				if (principal.userId === null)
					return Result.err(failure('unauthenticated', 'auth.required'))
				return Result.ok({ allow: await this.allowOf(principal.userId) })
			},
		})
		api.registerExtAction({
			extId,
			action: 'preference',
			method: 'POST',
			login: true,
			input: MessageSettings,
			output: MessageSettings,
			handle: ({ principal, input }) => this.setAllow(principal, input.allow),
		})
		api.registerExtAction({
			extId,
			action: 'block',
			method: 'POST',
			login: true,
			input: z.object({ userId: Id, on: z.boolean() }),
			output: z.object({ blocked: z.boolean() }),
			handle: ({ principal, input }) => this.setBlock(principal, input.userId, input.on),
		})
		api.registerExtAction({
			extId,
			action: 'blocks',
			method: 'GET',
			login: true,
			input: z.object({}),
			output: z.object({ items: z.array(UserRef) }),
			handle: ({ principal }) => this.listBlocks(principal),
		})
		api.registerExtAction({
			extId,
			action: 'block-state',
			method: 'GET',
			login: true,
			input: z.object({ userId: Id }),
			output: z.object({ blocked: z.boolean() }),
			handle: ({ principal, input }) => this.blockState(principal, input.userId),
		})
	}

	// ── Reading ────────────────────────────────────────────────────────────

	/** The viewer's conversations, newest activity first, and their unread total. */
	async list(principal: Principal): Promise<ForumResult<z.infer<typeof ConversationList>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const rows = await this.ctx.db
			.select({ conversation: conversations })
			.from(members)
			.innerJoin(conversations, eq(conversations.id, members.conversationId))
			.where(eq(members.userId, userId))
			.orderBy(desc(conversations.lastSeq), desc(conversations.createdAt))
			.limit(CONVERSATION_LIST_MAX)
		const items = await this.describe(
			userId,
			rows.map((row) => row.conversation),
		)
		return Result.ok({ items, unread: await this.unreadTotal(userId) })
	}

	/** One conversation and a page of its messages (the newest, or those before `before`). */
	async get(
		principal: Principal,
		conversationId: string,
		before?: number,
	): Promise<ForumResult<z.infer<typeof ConversationDetail>>> {
		const found = await this.membership(principal, conversationId)
		if (found.isErr()) return Result.err(found.error)
		const { userId, conversation } = found.value
		const page = await this.ctx.db
			.select(messageColumns)
			.from(messages)
			.where(
				and(
					eq(messages.conversationId, conversation.id),
					before === undefined ? undefined : lt(messages.seq, before),
				),
			)
			.orderBy(desc(messages.seq))
			.limit(MESSAGE_PAGE + 1)
		const hasMore = page.length > MESSAGE_PAGE
		const shown = page.slice(0, MESSAGE_PAGE).toReversed()
		const [described] = await this.describe(userId, [conversation])
		if (described === undefined) {
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'conversation' }))
		}
		return Result.ok({
			conversation: described,
			messages: await this.messageDtos(shown),
			hasMore,
		})
	}

	/**
	 * Answers at once when anything newer than `since` reached the viewer, else waits up to `wait`
	 * seconds for it. While waiting with a conversation open, the viewer counts as reading it, so
	 * its messages send them no notice.
	 */
	async poll(
		principal: Principal,
		since: number,
		conversationId: string | undefined,
		wait: number,
		conversationSince?: number,
	): Promise<ForumResult<PollResult>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		let open =
			conversationId !== undefined &&
			isEntityId(conversationId) &&
			(await this.isMember(userId, conversationId))
				? conversationId
				: undefined
		let latest = await this.latestSeq(userId)
		if (latest <= since && wait > 0) {
			this.presence.see(userId, open, Date.now() + (wait + 10) * 1000)
			await this.hub.wait(userId, wait * 1000)
			// Re-check membership after waiting: the user may have been removed from the group.
			if (open !== undefined && !(await this.isMember(userId, open))) {
				open = undefined
				this.presence.see(userId, undefined, 0)
			} else {
				// The next poll follows right away; keep counting the viewer as present until then.
				this.presence.see(userId, open, Date.now() + 10_000)
			}
			latest = await this.latestSeq(userId)
		} else {
			this.presence.see(userId, open, Date.now() + 10_000)
		}
		const cursor = conversationSince ?? since
		const limit = MESSAGE_PAGE * 2
		const fresh =
			open === undefined || (conversationSince === undefined && latest <= since)
				? []
				: await this.ctx.db
						.select(messageColumns)
						.from(messages)
						.where(and(eq(messages.conversationId, open), gt(messages.seq, cursor)))
						.orderBy(asc(messages.seq))
						.limit(limit)
		const fullBatch = fresh.length >= limit
		const lastFreshSeq = fresh.at(-1)?.seq
		const nextSeq =
			conversationSince === undefined && fullBatch && lastFreshSeq !== undefined
				? lastFreshSeq
				: Math.max(latest, since)
		return Result.ok({
			seq: nextSeq,
			messages: await this.messageDtos(fresh),
			changed: latest > since || fresh.length > 0,
			unread: await this.unreadTotal(userId),
		})
	}

	// ── Starting and writing ───────────────────────────────────────────────

	/** The direct conversation with a member, made when there is none yet. */
	async start(
		principal: Principal,
		targetRef: string,
	): Promise<ForumResult<z.infer<typeof Started>>> {
		const writer = this.writer(principal)
		if (writer.isErr()) return Result.err(writer.error)
		const userId = writer.value
		const target = await this.forum.getUser(targetRef, principal)
		if (target.isErr()) return Result.err(target.error)
		const targetId = target.value.id
		const key = directKeyOf(userId, targetId)
		const [existing] = await this.ctx.db
			.select({ id: conversations.id })
			.from(conversations)
			.where(eq(conversations.directKey, key))
		if (existing !== undefined) return Result.ok({ id: existing.id })
		const allowed = await this.mayReach(principal, targetId)
		if (allowed.isErr()) return Result.err(allowed.error)
		const limited = this.limited(this.startRate, principal)
		if (limited) return Result.err(limited)
		const id = await this.ctx.db.transaction(async (tx) => {
			const [made] = await tx
				.insert(conversations)
				.values({ kind: 'direct', ownerId: userId, directKey: key })
				.onConflictDoNothing({ target: conversations.directKey })
				.returning({ id: conversations.id })
			if (made === undefined) {
				// Both started it at once: the other one won.
				const [won] = await tx
					.select({ id: conversations.id })
					.from(conversations)
					.where(eq(conversations.directKey, key))
				return won?.id ?? ''
			}
			await tx.insert(members).values([
				{ conversationId: made.id, userId },
				{ conversationId: made.id, userId: targetId },
			])
			return made.id
		})
		return Result.ok({ id })
	}

	/** A new group with the viewer as owner. */
	async group(
		principal: Principal,
		rawTitle: string,
		memberRefs: readonly string[],
	): Promise<ForumResult<z.infer<typeof Started>>> {
		const writer = this.writer(principal)
		if (writer.isErr()) return Result.err(writer.error)
		const userId = writer.value
		const title = rawTitle.trim()
		if (Array.from(title).length > GROUP_TITLE_MAX) {
			return Result.err(
				failure('invalid', 'field.too_long', { field: 'title', max: GROUP_TITLE_MAX }),
			)
		}
		const others = await this.reachable(principal, memberRefs)
		if (others.isErr()) return Result.err(others.error)
		if (others.value.length === 0) return Result.err(failure('invalid', 'request.invalid'))
		if (others.value.length + 1 > GROUP_MEMBERS_MAX) {
			return Result.err(failure('invalid', 'messages.members_max', { max: GROUP_MEMBERS_MAX }))
		}
		const limited = this.limited(this.startRate, principal)
		if (limited) return Result.err(limited)
		const id = await this.ctx.db.transaction(async (tx) => {
			const [made] = await tx
				.insert(conversations)
				.values({ kind: 'group', title, ownerId: userId })
				.returning({ id: conversations.id })
			if (made === undefined) throw new Error('Conversation insert returned no row')
			await tx.insert(members).values(
				[userId, ...others.value].map((memberId) => ({
					conversationId: made.id,
					userId: memberId,
				})),
			)
			return made.id
		})
		return Result.ok({ id })
	}

	async send(
		principal: Principal,
		conversationId: string,
		rawBody: string,
	): Promise<ForumResult<MessageDto>> {
		const body = rawBody.trim()
		if (body === '') return Result.err(failure('invalid', 'field.empty', { field: 'content' }))
		if (Array.from(body).length > MESSAGE_BODY_MAX) {
			return Result.err(
				failure('invalid', 'field.too_long', { field: 'content', max: MESSAGE_BODY_MAX }),
			)
		}
		const writer = this.writer(principal)
		if (writer.isErr()) return Result.err(writer.error)
		const found = await this.membership(principal, conversationId)
		if (found.isErr()) return Result.err(found.error)
		const { userId, conversation } = found.value
		const memberRows = await this.ctx.db
			.select({ userId: members.userId, lastReadSeq: members.lastReadSeq })
			.from(members)
			.where(eq(members.conversationId, conversation.id))
		// Someone who closed their messages is not written to, even in a conversation from before.
		if (conversation.kind === 'direct') {
			const other = memberRows.find((row) => row.userId !== userId)
			if (other !== undefined) {
				const allowed = await this.mayReach(principal, other.userId)
				if (allowed.isErr()) return Result.err(allowed.error)
			}
		}
		const limited = this.limited(this.sendRate, principal)
		if (limited) return Result.err(limited)
		const row = await this.ctx.db.transaction(async (tx) => {
			const [written] = await tx
				.insert(messages)
				.values({ conversationId: conversation.id, authorId: userId, body })
				.returning(messageColumns)
			if (written === undefined) throw new Error('Message insert returned no row')
			await tx
				.update(conversations)
				.set({ lastSeq: sql`greatest(${conversations.lastSeq}, ${written.seq})` })
				.where(eq(conversations.id, conversation.id))
			await tx
				.update(members)
				.set({ lastReadSeq: sql`greatest(${members.lastReadSeq}, ${written.seq})` })
				.where(and(eq(members.conversationId, conversation.id), eq(members.userId, userId)))
			return written
		})
		this.hub.publish(memberRows.map((member) => member.userId))
		const [dto] = await this.messageDtos([row])
		if (dto === undefined) throw new Error('Message lost its author')
		await this.notify(row, dto.author, memberRows)
		return Result.ok(dto)
	}

	/** Marks a conversation seen up to `seq`; returns the viewer's unread total. */
	async read(
		principal: Principal,
		conversationId: string,
		seq: number,
	): Promise<ForumResult<Readonly<{ unread: number }>>> {
		const found = await this.membership(principal, conversationId)
		if (found.isErr()) return Result.err(found.error)
		const { userId, conversation } = found.value
		const upTo = Math.min(seq, conversation.lastSeq)
		await this.ctx.db
			.update(members)
			.set({ lastReadSeq: sql`greatest(${members.lastReadSeq}, ${upTo})` })
			.where(and(eq(members.conversationId, conversation.id), eq(members.userId, userId)))
		return Result.ok({ unread: await this.unreadTotal(userId) })
	}

	// ── Groups ─────────────────────────────────────────────────────────────

	/** Leaves a group; the owner's role passes to the longest member, and an empty group goes. */
	async leave(
		principal: Principal,
		conversationId: string,
	): Promise<ForumResult<Readonly<{ left: boolean }>>> {
		const found = await this.membership(principal, conversationId)
		if (found.isErr()) return Result.err(found.error)
		const { userId, conversation } = found.value
		if (conversation.kind !== 'group') return Result.err(failure('invalid', 'request.invalid'))
		await this.ctx.db.transaction(async (tx) => {
			await tx
				.delete(members)
				.where(and(eq(members.conversationId, conversation.id), eq(members.userId, userId)))
			await this.settleGroup(tx, conversation.id, userId)
		})
		return Result.ok({ left: true })
	}

	/** The owner adds or removes people of a group. */
	async changeMembers(
		principal: Principal,
		conversationId: string,
		addRefs: readonly string[],
		removeIds: readonly string[],
	): Promise<ForumResult<ConversationDto>> {
		const found = await this.ownedGroup(principal, conversationId)
		if (found.isErr()) return Result.err(found.error)
		const { userId, conversation } = found.value
		const current = await this.memberIds(conversation.id)
		const added = await this.reachable(principal, addRefs)
		if (added.isErr()) return Result.err(added.error)
		const joining = added.value.filter((id) => !current.includes(id))
		const leaving = removeIds.filter((id) => id !== userId && current.includes(id))
		if (current.length - leaving.length + joining.length > GROUP_MEMBERS_MAX) {
			return Result.err(failure('invalid', 'messages.members_max', { max: GROUP_MEMBERS_MAX }))
		}
		await this.ctx.db.transaction(async (tx) => {
			if (leaving.length > 0) {
				await tx
					.delete(members)
					.where(and(eq(members.conversationId, conversation.id), inArray(members.userId, leaving)))
			}
			if (joining.length > 0) {
				// Newcomers see the history but start with nothing unread.
				await tx.insert(members).values(
					joining.map((memberId) => ({
						conversationId: conversation.id,
						userId: memberId,
						lastReadSeq: conversation.lastSeq,
					})),
				)
			}
		})
		const [described] = await this.describe(userId, [conversation])
		if (described === undefined) throw new Error('Group vanished while changing members')
		return Result.ok(described)
	}

	async rename(
		principal: Principal,
		conversationId: string,
		rawTitle: string,
	): Promise<ForumResult<ConversationDto>> {
		const found = await this.ownedGroup(principal, conversationId)
		if (found.isErr()) return Result.err(found.error)
		const { userId, conversation } = found.value
		const title = rawTitle.trim()
		if (Array.from(title).length > GROUP_TITLE_MAX) {
			return Result.err(
				failure('invalid', 'field.too_long', { field: 'title', max: GROUP_TITLE_MAX }),
			)
		}
		await this.ctx.db
			.update(conversations)
			.set({ title })
			.where(eq(conversations.id, conversation.id))
		const [described] = await this.describe(userId, [{ ...conversation, title }])
		if (described === undefined) throw new Error('Group vanished while renaming')
		return Result.ok(described)
	}

	// ── Settings ───────────────────────────────────────────────────────────

	async allowOf(userId: string): Promise<Allow> {
		if (!isEntityId(userId)) return 'everyone'
		const [row] = await this.ctx.db
			.select({ allow: messageSettings.allow })
			.from(messageSettings)
			.where(eq(messageSettings.userId, userId))
		return row?.allow ?? 'everyone'
	}

	async setAllow(
		principal: Principal,
		allow: Allow,
	): Promise<ForumResult<z.infer<typeof MessageSettings>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		await this.ctx.db
			.insert(messageSettings)
			.values({ userId, allow })
			.onConflictDoUpdate({
				target: messageSettings.userId,
				set: { allow, updatedAt: new Date() },
			})
		return Result.ok({ allow })
	}

	async setBlock(
		principal: Principal,
		targetRef: string,
		on: boolean,
	): Promise<ForumResult<Readonly<{ blocked: boolean }>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const target = await this.forum.getUser(targetRef, principal)
		if (target.isErr()) return Result.err(target.error)
		const targetId = target.value.id
		if (targetId === userId) return Result.err(failure('invalid', 'messages.self'))
		if (on) {
			await this.ctx.db
				.insert(blocks)
				.values({ blockerId: userId, blockedId: targetId })
				.onConflictDoNothing()
		} else {
			await this.ctx.db
				.delete(blocks)
				.where(and(eq(blocks.blockerId, userId), eq(blocks.blockedId, targetId)))
		}
		return Result.ok({ blocked: on })
	}

	async listBlocks(principal: Principal): Promise<ForumResult<Readonly<{ items: UserRef[] }>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const rows = await this.ctx.db
			.select({ blockedId: blocks.blockedId })
			.from(blocks)
			.where(eq(blocks.blockerId, userId))
			.orderBy(desc(blocks.createdAt))
			.limit(200)
		const map = await this.users(rows.map((row) => row.blockedId))
		const items = rows.map(
			(row) => map.get(row.blockedId) ?? userRef(placeholderUser(row.blockedId)),
		)
		return Result.ok({ items })
	}

	async blockState(
		principal: Principal,
		targetRef: string,
	): Promise<ForumResult<Readonly<{ blocked: boolean }>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const target = await this.forum.getUser(targetRef, principal)
		if (target.isErr()) return Result.err(target.error)
		return Result.ok({ blocked: await this.hasBlocked(userId, target.value.id) })
	}

	private async hasBlocked(blockerId: string, blockedId: string): Promise<boolean> {
		const [row] = await this.ctx.db
			.select({ blockedId: blocks.blockedId })
			.from(blocks)
			.where(and(eq(blocks.blockerId, blockerId), eq(blocks.blockedId, blockedId)))
		return row !== undefined
	}

	// ── Helpers ────────────────────────────────────────────────────────────

	/** The signed-in member, when they may write at all (a ban stops messages too). */
	private writer(principal: Principal): ForumResult<string> {
		if (principal.userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		if (!this.forum.can(principal, SEND_NODE)) {
			return Result.err(failure('forbidden', 'permission.denied'))
		}
		return Result.ok(principal.userId)
	}

	private limited(window: RateWindow, principal: Principal) {
		// A bot spends its owner's allowance.
		const seconds = window.take(rateSubject(principal) ?? '')
		return seconds === 0
			? null
			: failure('rate_limited', 'rate.limited', { bucket: 'messages', seconds })
	}

	/** Whether the viewer may start talking to `targetId`, as blocks and the target's setting say. */
	private async mayReach(principal: Principal, targetId: string): Promise<ForumResult<void>> {
		if (targetId === principal.userId) return Result.err(failure('invalid', 'messages.self'))
		if (targetId === (await this.forum.findGhostId())) {
			return Result.err(failure('forbidden', 'permission.denied'))
		}
		const viewerId = principal.userId ?? ''
		if (await this.hasBlocked(viewerId, targetId)) {
			return Result.err(failure('forbidden', 'messages.blocked'))
		}
		if (this.forum.can(principal, CONTACT_ANYONE)) return Result.ok(undefined)
		// A block reads like a closed inbox, so it is not given away.
		if (await this.hasBlocked(targetId, viewerId)) {
			return Result.err(failure('forbidden', 'messages.closed'))
		}
		const allow = await this.allowOf(targetId)
		if (allow === 'nobody') return Result.err(failure('forbidden', 'messages.closed'))
		if (allow === 'following') {
			const follows = await this.forum.followsUser(targetId, viewerId)
			// Without a follow plugin there is no one to follow: the setting cannot be met, so it lapses.
			if (follows === false) return Result.err(failure('forbidden', 'messages.closed'))
		}
		return Result.ok(undefined)
	}

	/** The members `refs` name (ID or handle), each of whom the viewer may reach; without the viewer. */
	private async reachable(
		principal: Principal,
		refs: readonly string[],
	): Promise<ForumResult<string[]>> {
		const ids: string[] = []
		for (const ref of new Set(refs)) {
			// oxlint-disable-next-line no-await-in-loop -- a group is at most twenty people.
			const user = await this.forum.getUser(ref, principal)
			if (user.isErr()) return Result.err(user.error)
			if (user.value.id === principal.userId || ids.includes(user.value.id)) continue
			// oxlint-disable-next-line no-await-in-loop -- see above.
			const allowed = await this.mayReach(principal, user.value.id)
			if (allowed.isErr()) return Result.err(allowed.error)
			ids.push(user.value.id)
		}
		return Result.ok(ids)
	}

	private async isMember(userId: string, conversationId: string): Promise<boolean> {
		const [row] = await this.ctx.db
			.select({ id: members.userId })
			.from(members)
			.where(and(eq(members.conversationId, conversationId), eq(members.userId, userId)))
		return row !== undefined
	}

	private async membership(principal: Principal, conversationId: string) {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const missing = Result.err(failure('not_found', 'entity.not_found', { entity: 'conversation' }))
		if (!isEntityId(conversationId)) return missing
		const [row] = await this.ctx.db
			.select({ conversation: conversations })
			.from(members)
			.innerJoin(conversations, eq(conversations.id, members.conversationId))
			.where(and(eq(members.conversationId, conversationId), eq(members.userId, userId)))
		return row === undefined ? missing : Result.ok({ userId, conversation: row.conversation })
	}

	private async ownedGroup(principal: Principal, conversationId: string) {
		const writer = this.writer(principal)
		if (writer.isErr()) return writer
		if (!this.forum.can(principal, MANAGE_NODE)) {
			return Result.err(failure('forbidden', 'permission.denied'))
		}
		const found = await this.membership(principal, conversationId)
		if (found.isErr()) return found
		const { conversation } = found.value
		if (conversation.kind !== 'group' || conversation.ownerId !== found.value.userId) {
			return Result.err(failure('forbidden', 'permission.denied'))
		}
		return found
	}

	private async memberIds(conversationId: string): Promise<string[]> {
		const rows = await this.ctx.db
			.select({ userId: members.userId })
			.from(members)
			.where(eq(members.conversationId, conversationId))
		return rows.map((row) => row.userId)
	}

	/** After someone left a group: hand ownership on, or remove the group once it is empty. */
	private async settleGroup(
		tx: Parameters<Parameters<PluginDatabase<MessagesTables>['transaction']>[0]>[0],
		conversationId: string,
		leftId: string,
	): Promise<void> {
		const [next] = await tx
			.select({ userId: members.userId })
			.from(members)
			.where(eq(members.conversationId, conversationId))
			.orderBy(asc(members.joinedAt))
			.limit(1)
		if (next === undefined) {
			await tx.delete(messages).where(eq(messages.conversationId, conversationId))
			await tx.delete(conversations).where(eq(conversations.id, conversationId))
			return
		}
		await tx
			.update(conversations)
			.set({ ownerId: next.userId })
			.where(and(eq(conversations.id, conversationId), eq(conversations.ownerId, leftId)))
	}

	private async latestSeq(userId: string): Promise<number> {
		const [row] = await this.ctx.db
			.select({ value: max(conversations.lastSeq) })
			.from(members)
			.innerJoin(conversations, eq(conversations.id, members.conversationId))
			.where(eq(members.userId, userId))
		return row?.value ?? 0
	}

	private async unreadByConversation(
		userId: string,
		ids?: readonly string[],
	): Promise<Map<string, number>> {
		const rows = await this.ctx.db
			.select({ id: messages.conversationId, value: count() })
			.from(messages)
			.innerJoin(
				members,
				and(eq(members.conversationId, messages.conversationId), eq(members.userId, userId)),
			)
			.where(
				and(
					gt(messages.seq, members.lastReadSeq),
					ne(messages.authorId, userId),
					ids === undefined ? undefined : inArray(messages.conversationId, [...ids]),
				),
			)
			.groupBy(messages.conversationId)
		return new Map(rows.map((row) => [row.id, row.value]))
	}

	private async unreadTotal(userId: string): Promise<number> {
		let total = 0
		for (const value of (await this.unreadByConversation(userId)).values()) total += value
		return total
	}

	/** Users by ID; one the core cannot find shows as a stand-in. */
	private async users(ids: Iterable<string>): Promise<Map<string, UserRef>> {
		const unique = [...new Set(ids)]
		const found = await Promise.all(unique.map((id) => this.forum.getUser(id)))
		return new Map(
			unique.map((id, index) => {
				const user = found[index]
				return [id, userRef(user?.isOk() ? user.value : placeholderUser(id))]
			}),
		)
	}

	private async messageDtos(rows: readonly MessageRow[]): Promise<MessageDto[]> {
		const authors = await this.users(rows.map((row) => row.authorId))
		return rows.map((row) => ({
			id: row.id,
			seq: row.seq,
			conversationId: row.conversationId,
			author: authors.get(row.authorId) ?? userRef(placeholderUser(row.authorId)),
			body: row.body,
			createdAt: row.createdAt.toISOString(),
		}))
	}

	/** Conversations as the viewer sees them: members, newest message and unread count. */
	private async describe(
		userId: string,
		list: readonly (typeof conversations.$inferSelect)[],
	): Promise<ConversationDto[]> {
		if (list.length === 0) return []
		const ids = list.map((conversation) => conversation.id)
		const lastSeqs = list.map((conversation) => conversation.lastSeq).filter((seq) => seq > 0)
		const [memberRows, lastRows, unread] = await Promise.all([
			this.ctx.db
				.select({ conversationId: members.conversationId, userId: members.userId })
				.from(members)
				.where(inArray(members.conversationId, ids))
				.orderBy(asc(members.joinedAt)),
			lastSeqs.length === 0
				? Promise.resolve([])
				: this.ctx.db.select(messageColumns).from(messages).where(inArray(messages.seq, lastSeqs)),
			this.unreadByConversation(userId, ids),
		])
		const people = await this.users([
			...memberRows.map((row) => row.userId),
			...lastRows.map((row) => row.authorId),
		])
		const lastByConversation = new Map(lastRows.map((row) => [row.conversationId, row]))
		return list.map((conversation) => {
			const last = lastByConversation.get(conversation.id)
			return {
				id: conversation.id,
				kind: conversation.kind,
				title: conversation.title,
				ownerId: conversation.ownerId,
				members: memberRows
					.filter((row) => row.conversationId === conversation.id)
					.map((row) => people.get(row.userId) ?? userRef(placeholderUser(row.userId))),
				lastMessage:
					last === undefined
						? null
						: {
								id: last.id,
								seq: last.seq,
								conversationId: last.conversationId,
								author: people.get(last.authorId) ?? userRef(placeholderUser(last.authorId)),
								body: last.body,
								createdAt: last.createdAt.toISOString(),
							},
				unread: unread.get(conversation.id) ?? 0,
				updatedAt: (last?.createdAt ?? conversation.createdAt).toISOString(),
			}
		})
	}

	/**
	 * One notice per unread streak: to each other member who is not looking at the conversation
	 * and had nothing unread in it before this message.
	 */
	private async notify(
		message: MessageRow,
		author: UserRef,
		memberRows: readonly Readonly<{ userId: string; lastReadSeq: number }>[],
	): Promise<void> {
		const mutedBy = await this.ctx.db
			.select({ id: blocks.blockerId })
			.from(blocks)
			.where(eq(blocks.blockedId, message.authorId))
		const muted = new Set(mutedBy.map((row) => row.id))
		for (const member of memberRows) {
			if (member.userId === message.authorId || muted.has(member.userId)) continue
			if (this.presence.isLooking(member.userId, message.conversationId)) continue
			try {
				// oxlint-disable-next-line no-await-in-loop -- a conversation is at most twenty people.
				const [before] = await this.ctx.db
					.select({ value: count() })
					.from(messages)
					.where(
						and(
							eq(messages.conversationId, message.conversationId),
							gt(messages.seq, member.lastReadSeq),
							lt(messages.seq, message.seq),
							ne(messages.authorId, member.userId),
						),
					)
				if ((before?.value ?? 0) > 0) continue
				const detail = noticeDetail('notice.message', { actor: author.displayName })
				// oxlint-disable-next-line no-await-in-loop -- see above.
				await this.forum.deliverNotification({
					id: messageNoticeId(message.conversationId, member.userId, member.lastReadSeq),
					recipientId: member.userId,
					kind: 'message.received',
					...noticeFields(detail),
					body: Array.from(message.body).slice(0, 120).join(''),
					path: `/messages/${message.conversationId}`,
					actor: author,
					createdAt: message.createdAt.toISOString(),
				})
			} catch (error) {
				// The message is saved; a notice that cannot go out is not worth failing it for.
				this.ctx.log.error('could not send the message notice', {
					error,
					recipientId: member.userId,
				})
			}
		}
	}

	/**
	 * Returns a single message strictly when `principal` is a current member of its conversation.
	 * Intentionally omits `conversationId` and neighbor messages so moderation only sees the reported line.
	 */
	private async lookupReportableMessage(
		principal: Principal,
		messageId: string,
	): Promise<ReportableMessage | null> {
		if (principal.userId === null || !isEntityId(messageId)) return null
		const [row] = await this.ctx.db
			.select({
				id: messages.id,
				authorId: messages.authorId,
				body: messages.body,
			})
			.from(messages)
			.innerJoin(
				members,
				and(
					eq(members.conversationId, messages.conversationId),
					eq(members.userId, principal.userId),
				),
			)
			.where(eq(messages.id, messageId))
			.limit(1)
		return row ?? null
	}

	private async removeUser(userId: string, ghostId: string): Promise<void> {
		await this.ctx.db.transaction(async (tx) => {
			const groups = await tx
				.select({ id: members.conversationId })
				.from(members)
				.innerJoin(conversations, eq(conversations.id, members.conversationId))
				.where(and(eq(members.userId, userId), eq(conversations.kind, 'group')))
			await tx.delete(members).where(eq(members.userId, userId))
			for (const group of groups) {
				// oxlint-disable-next-line no-await-in-loop -- a member is in few groups.
				await this.settleGroup(tx, group.id, userId)
			}
			// What they wrote stays, under Ghost, like their posts.
			await tx.update(messages).set({ authorId: ghostId }).where(eq(messages.authorId, userId))
			await tx.delete(messageSettings).where(eq(messageSettings.userId, userId))
			await tx.delete(blocks).where(or(eq(blocks.blockerId, userId), eq(blocks.blockedId, userId)))
		})
	}
}
