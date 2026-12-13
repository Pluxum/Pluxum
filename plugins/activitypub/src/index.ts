import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { publicHttpUrl, type ForumApiService } from '@pluxum/api'
import type { ForumAuth } from '@pluxum/auth'
import type { ForumResult, PostAfterWriteEvent } from '@pluxum/core'
import type { ForumApi } from '@pluxum/core/types'
import { errorDetail, failure, GUEST, isEntityId, type Principal } from '@pluxum/domain'
import { definePlugin, type PluginHttpRequestInit } from '@pluxum/sdk'
import { Result } from 'better-result'
import { and, eq, isNull, or } from 'drizzle-orm'
import { z } from 'zod'
import {
	activitypubTables,
	apDeliveries,
	apFollowers,
	apFollowing,
	apKeys,
	apObjects,
} from './database.ts'
import { generateActorKeyPair, signRequestHeaders, verifyRequestSignature } from './signatures.ts'

export {
	activitypubSchema,
	activitypubTables,
	apDeliveries,
	apFollowers,
	apFollowing,
	apKeys,
	apObjects,
	type ActivityPubTables,
} from './database.ts'

/** `src/` and `dist/` sit at the same depth, so one path serves both. */
export const ACTIVITYPUB_MIGRATIONS_DIR = resolve(import.meta.dirname, '../migrations')

export const ACTIVITYPUB_EXT_ID = 'forum-activitypub'
export const ACTIVITYPUB_HOOK_ID = 'forum-activitypub.federate'

export const ForumActivityPubConfig = z.object({
	enabled: z.boolean().default(true).meta({ title: '启用 ActivityPub 联邦' }),
	publicOrigin: z.string().default('').meta({
		title: '对外公网 Origin（可选）',
		description: '留空时自动沿用 Pluxum Auth 的公网地址',
	}),
	blockedDomains: z.string().default('').meta({ title: '屏蔽的远程实例域名（逗号分隔）' }),
})
export type ForumActivityPubConfig = z.infer<typeof ForumActivityPubConfig>

const ActorSummaryDto = z.object({
	actorUri: z.string(),
	inboxUri: z.string(),
	status: z.string().optional(),
})
type ActorSummaryDto = z.infer<typeof ActorSummaryDto>

const StatusDto = z.object({
	enabled: z.boolean(),
	fediverseHandle: z.string(),
	actorUri: z.string(),
	followersCount: z.number().int(),
	followingCount: z.number().int(),
	followers: z.array(ActorSummaryDto),
	following: z.array(ActorSummaryDto),
})
type StatusDto = z.infer<typeof StatusDto>

const StatusInput = z.object({ handle: z.string().min(1).max(64) })
const FollowInput = z.object({ acct: z.string().min(3).max(200) })
const UnfollowInput = z.object({ actorUri: z.string().min(8).max(500) })
const UnfollowOutput = z.object({ actorUri: z.string(), unfollowed: z.boolean() })
type UnfollowOutput = z.infer<typeof UnfollowOutput>

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null
}

function escapeHtml(text: string): string {
	return text
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
}

type FetchLike = (url: string, init?: PluginHttpRequestInit) => Promise<Response>

let testFetchOverride: FetchLike | undefined

/** Test hook for intercepting outbound ActivityPub HTTP requests offline. */
export function setActivityPubFetchForTest(fn: FetchLike | undefined): void {
	testFetchOverride = fn
}

// Keep service type imports active so `@pluxum/sdk` `Services` augmentation stays visible.
type _RequiredServices = readonly [ForumApi, ForumApiService, ForumAuth]

/**
 * ActivityPub / Fediverse federation (`@pluxum/activitypub`).
 * Exposes WebFinger, NodeInfo 2.0, ActivityStreams Actor/Outbox/Notes, RSA-2048 signed
 * inbox & outbound deliveries, and keeps non-public category content strictly isolated.
 */
export class ForumActivityPubPlugin extends definePlugin({
	id: 'activitypub',
	inject: ['forum', 'api', 'auth'],
	config: ForumActivityPubConfig,
	database: activitypubTables,
}) {
	private doFetch(url: string, init?: PluginHttpRequestInit): Promise<Response> {
		return testFetchOverride ? testFetchOverride(url, init) : this.ctx.http.fetch(url, init)
	}

	override setup(): void {
		this.forum.registerUserRemoval({
			id: `${ACTIVITYPUB_EXT_ID}.removal`,
			remove: async ({ userId }) => {
				await this.ctx.db.transaction(async (tx) => {
					await tx.delete(apKeys).where(eq(apKeys.userId, userId))
					await tx.delete(apFollowers).where(eq(apFollowers.userId, userId))
					await tx.delete(apFollowing).where(eq(apFollowing.userId, userId))
				})
			},
		})
		this.forum.registerUiSlots({
			id: ACTIVITYPUB_EXT_ID,
			slots: ['user.header', 'user.profile.tabs'],
		})
		this.forum.registerPostHook({
			id: ACTIVITYPUB_HOOK_ID,
			afterWrite: (event) => this.onPostWritten(event),
		})
		this.api.registerRawHandler({
			id: `${ACTIVITYPUB_EXT_ID}.well-known`,
			scope: 'well-known',
			handle: (req) => this.handleWellKnown(req),
		})
		this.api.registerRawHandler({
			id: `${ACTIVITYPUB_EXT_ID}.ap`,
			scope: 'ap',
			handle: (req) => this.handleAp(req),
		})
		this.api.registerExtAction({
			extId: ACTIVITYPUB_EXT_ID,
			action: 'status',
			method: 'GET',
			login: false,
			input: StatusInput,
			output: StatusDto,
			handle: ({ input }) => this.getStatus(input.handle),
		})
		this.api.registerExtAction({
			extId: ACTIVITYPUB_EXT_ID,
			action: 'follow',
			method: 'POST',
			login: true,
			input: FollowInput,
			output: ActorSummaryDto,
			handle: ({ principal, input }) => this.followRemote(principal, input.acct),
		})
		this.api.registerExtAction({
			extId: ACTIVITYPUB_EXT_ID,
			action: 'unfollow',
			method: 'POST',
			login: true,
			input: UnfollowInput,
			output: UnfollowOutput,
			handle: ({ principal, input }) => this.unfollowRemote(principal, input.actorUri),
		})
	}

	private origin(): string {
		const raw =
			this.ctx.config.publicOrigin.trim() || this.auth.publicOrigin() || 'https://pluxum.example'
		return raw.endsWith('/') ? raw.slice(0, -1) : raw
	}

	private domain(): string {
		try {
			return new URL(this.origin()).host
		} catch {
			return 'pluxum.example'
		}
	}

	private blockedSet(): Set<string> {
		return new Set(
			this.ctx.config.blockedDomains
				.split(',')
				.map((s) => s.trim().toLowerCase())
				.filter(Boolean),
		)
	}

	private async ensureKeys(
		userId: string,
	): Promise<Readonly<{ publicKeyPem: string; privateKeyPem: string }>> {
		const [existing] = await this.ctx.db.select().from(apKeys).where(eq(apKeys.userId, userId))
		if (existing) return existing
		const pair = generateActorKeyPair()
		await this.ctx.db
			.insert(apKeys)
			.values({ userId, publicKeyPem: pair.publicKeyPem, privateKeyPem: pair.privateKeyPem })
			.onConflictDoNothing()
		const [stored] = await this.ctx.db.select().from(apKeys).where(eq(apKeys.userId, userId))
		return stored ?? pair
	}

	private actorIdFor(handle: string): string {
		return `${this.origin()}/ap/users/${encodeURIComponent(handle)}`
	}

	private asJson(
		data: unknown,
		status = 200,
		contentType = 'application/activity+json; charset=utf-8',
	) {
		return new Response(JSON.stringify(data), {
			status,
			headers: { 'content-type': contentType },
		})
	}

	private async handleWellKnown(request: Request): Promise<Response | null> {
		if (!this.ctx.config.enabled) {
			return Response.json(errorDetail('activitypub.disabled'), { status: 404 })
		}
		const url = new URL(request.url)
		if (url.pathname === '/.well-known/webfinger' && request.method === 'GET') {
			const resource = url.searchParams.get('resource') ?? ''
			const bare = resource.startsWith('acct:') ? resource.slice(5) : resource
			const [handle, host] = bare.split('@')
			if (!handle || (host && host.toLowerCase() !== this.domain().toLowerCase())) {
				return new Response('Not found', { status: 404 })
			}
			const user = await this.forum.findUserByHandle(handle)
			if (!user) return new Response('Not found', { status: 404 })
			const actorUri = this.actorIdFor(user.handle)
			return this.asJson(
				{
					subject: `acct:${user.handle}@${this.domain()}`,
					aliases: [actorUri],
					links: [{ rel: 'self', type: 'application/activity+json', href: actorUri }],
				},
				200,
				'application/jrd+json; charset=utf-8',
			)
		}
		if (url.pathname === '/.well-known/nodeinfo' && request.method === 'GET') {
			return this.asJson(
				{
					links: [
						{
							rel: 'http://nodeinfo.diaspora.software/ns/schema/2.0',
							href: `${this.origin()}/nodeinfo/2.0`,
						},
					],
				},
				200,
				'application/json; charset=utf-8',
			)
		}
		if (url.pathname === '/nodeinfo/2.0' && request.method === 'GET') {
			return this.asJson(
				{
					version: '2.0',
					software: { name: 'pluxum', version: '0.1.0' },
					protocols: ['activitypub'],
					openRegistrations: true,
					metadata: { nodeName: this.forum.site().name },
				},
				200,
				'application/json; charset=utf-8',
			)
		}
		return null
	}

	private async handleAp(request: Request): Promise<Response | null> {
		if (!this.ctx.config.enabled) {
			return Response.json(errorDetail('activitypub.disabled'), { status: 404 })
		}
		const url = new URL(request.url)
		const path = url.pathname

		// POST /ap/inbox or /ap/users/:handle/inbox
		if (
			request.method === 'POST' &&
			(path === '/ap/inbox' || /^\/ap\/users\/[^/]+\/inbox$/u.test(path))
		) {
			const match = /^\/ap\/users\/([^/]+)\/inbox$/u.exec(path)
			const targetHandle = match ? decodeURIComponent(match[1] ?? '') : undefined
			return this.receiveInbox(request, targetHandle)
		}

		if (request.method !== 'GET') return null

		const userMatch = /^\/ap\/users\/([^/]+)$/u.exec(path)
		if (userMatch?.[1]) {
			const handle = decodeURIComponent(userMatch[1])
			const user = await this.forum.findUserByHandle(handle)
			if (!user) return new Response('Not found', { status: 404 })
			const keys = await this.ensureKeys(user.id)
			const id = this.actorIdFor(user.handle)
			return this.asJson({
				'@context': ['https://www.w3.org/ns/activitystreams', 'https://w3id.org/security/v1'],
				id,
				type: 'Person',
				preferredUsername: user.handle,
				name: user.displayName,
				url: `${this.origin()}/u/${user.handle}`,
				inbox: `${id}/inbox`,
				outbox: `${id}/outbox`,
				followers: `${id}/followers`,
				following: `${id}/following`,
				endpoints: { sharedInbox: `${this.origin()}/ap/inbox` },
				publicKey: {
					id: `${id}#main-key`,
					owner: id,
					publicKeyPem: keys.publicKeyPem,
				},
			})
		}

		const outboxMatch = /^\/ap\/users\/([^/]+)\/outbox$/u.exec(path)
		if (outboxMatch?.[1]) {
			const handle = decodeURIComponent(outboxMatch[1])
			const user = await this.forum.findUserByHandle(handle)
			if (!user) return new Response('Not found', { status: 404 })
			const actorUri = this.actorIdFor(user.handle)
			const posts = await this.forum.listRecentPublicPostsByUser(user.id, 20)
			const items = posts.map((p) => {
				const noteId = `${this.origin()}/ap/notes/${p.postId}`
				return {
					id: `${noteId}/activity`,
					type: 'Create',
					actor: actorUri,
					published: p.createdAt,
					to: ['https://www.w3.org/ns/activitystreams#Public'],
					object: {
						id: noteId,
						type: 'Note',
						attributedTo: actorUri,
						content: `<p>${escapeHtml(p.body)}</p>`,
						published: p.createdAt,
						url: `${this.origin()}/t/${p.threadRef}`,
						to: ['https://www.w3.org/ns/activitystreams#Public'],
					},
				}
			})
			return this.asJson({
				'@context': 'https://www.w3.org/ns/activitystreams',
				id: `${actorUri}/outbox`,
				type: 'OrderedCollection',
				totalItems: items.length,
				orderedItems: items,
			})
		}

		const listMatch = /^\/ap\/users\/([^/]+)\/(followers|following)$/u.exec(path)
		if (listMatch?.[1] && listMatch[2]) {
			const handle = decodeURIComponent(listMatch[1])
			const kind = listMatch[2]
			const user = await this.forum.findUserByHandle(handle)
			if (!user) return new Response('Not found', { status: 404 })
			const actorUri = this.actorIdFor(user.handle)
			const rows =
				kind === 'followers'
					? await this.ctx.db
							.select({ actorUri: apFollowers.actorUri })
							.from(apFollowers)
							.where(eq(apFollowers.userId, user.id))
					: await this.ctx.db
							.select({ actorUri: apFollowing.actorUri })
							.from(apFollowing)
							.where(and(eq(apFollowing.userId, user.id), eq(apFollowing.status, 'accepted')))
			return this.asJson({
				'@context': 'https://www.w3.org/ns/activitystreams',
				id: `${actorUri}/${kind}`,
				type: 'OrderedCollection',
				totalItems: rows.length,
				orderedItems: rows.map((r) => r.actorUri),
			})
		}

		const noteMatch = /^\/ap\/notes\/([^/]+)$/u.exec(path)
		if (noteMatch?.[1]) {
			const postId = noteMatch[1]
			const publicCheck = await this.forum.locatePost(GUEST, postId)
			if (publicCheck.isErr()) return new Response('Not found', { status: 404 })
			const snap = await this.forum.postSnapshot(postId)
			if (!snap || (await this.forum.anonymousThreadIds([snap.threadId])).size) {
				return new Response('Not found', { status: 404 })
			}
			const author = await this.forum.getUser(snap.authorId)
			if (author.isErr()) return new Response('Not found', { status: 404 })
			const actorUri = this.actorIdFor(author.value.handle)
			return this.asJson({
				'@context': 'https://www.w3.org/ns/activitystreams',
				id: `${this.origin()}/ap/notes/${snap.postId}`,
				type: 'Note',
				attributedTo: actorUri,
				content: `<p>${escapeHtml(snap.body)}</p>`,
				url: `${this.origin()}/t/${snap.threadRef}`,
				to: ['https://www.w3.org/ns/activitystreams#Public'],
			})
		}

		return null
	}

	private async resolveRemotePublicKey(actorUrl: string, keyId: string): Promise<string | null> {
		try {
			const res = await this.doFetch(actorUrl, {
				headers: { accept: 'application/activity+json, application/ld+json, application/json' },
			})
			if (!res.ok) {
				await res.body?.cancel()
				return null
			}
			const json: unknown = await res.json()
			if (!record(json) || json.id !== actorUrl) return null
			const pk = json.publicKey
			if (
				record(pk) &&
				pk.id === keyId &&
				pk.owner === actorUrl &&
				typeof pk.publicKeyPem === 'string'
			) {
				return pk.publicKeyPem
			}
			return null
		} catch {
			return null
		}
	}

	private async fetchRemoteActor(
		actorUri: string,
	): Promise<{ inboxUri: string; sharedInboxUri: string | null } | null> {
		try {
			const res = await this.doFetch(actorUri, {
				headers: { accept: 'application/activity+json, application/ld+json, application/json' },
			})
			if (!res.ok) {
				await res.body?.cancel()
				return null
			}
			const json: unknown = await res.json()
			if (
				!record(json) ||
				json.id !== actorUri ||
				typeof json.inbox !== 'string' ||
				!publicHttpUrl(json.inbox)
			) {
				return null
			}
			const endpoints = record(json.endpoints) ? json.endpoints : null
			const sharedInboxUri =
				endpoints && typeof endpoints.sharedInbox === 'string' ? endpoints.sharedInbox : null
			return { inboxUri: json.inbox, sharedInboxUri }
		} catch {
			return null
		}
	}

	private async receiveInbox(request: Request, targetHandle?: string): Promise<Response> {
		const rawBody = await request.text()

		let activity: unknown
		try {
			activity = JSON.parse(rawBody)
		} catch {
			return Response.json({ error: 'invalid JSON' }, { status: 400 })
		}
		if (
			!record(activity) ||
			typeof activity.type !== 'string' ||
			typeof activity.actor !== 'string'
		) {
			return Response.json({ error: 'invalid activity' }, { status: 400 })
		}
		const actorUri = activity.actor
		try {
			const host = new URL(actorUri).host.toLowerCase()
			if (this.blockedSet().has(host)) {
				return Response.json({ error: 'blocked domain' }, { status: 403 })
			}
		} catch {
			return Response.json({ error: 'invalid actor URI' }, { status: 400 })
		}

		if (!publicHttpUrl(actorUri) || new URL(actorUri).origin === new URL(this.origin()).origin) {
			return new Response('Invalid remote actor', { status: 403 })
		}
		const verified = await verifyRequestSignature(
			request,
			rawBody,
			(keyId) => this.resolveRemotePublicKey(actorUri, keyId),
			new URL(this.origin()).host,
		)
		if (!verified.ok) return Response.json({ error: verified.reason }, { status: 401 })
		const targetHandleFromObj = (obj: unknown): string | undefined => {
			const objUri =
				typeof obj === 'string' ? obj : record(obj) && typeof obj.id === 'string' ? obj.id : ''
			try {
				const m = /^\/ap\/users\/([^/]+)$/u.exec(new URL(objUri).pathname)
				if (!m?.[1]) return undefined
				const handle = decodeURIComponent(m[1])
				return objUri === this.actorIdFor(handle) && (!targetHandle || targetHandle === handle)
					? handle
					: undefined
			} catch {
				return undefined
			}
		}

		if (activity.type === 'Follow') {
			const handle = targetHandleFromObj(activity.object)
			if (!handle) return new Response('Accepted', { status: 202 })
			const user = await this.forum.findUserByHandle(handle)
			if (!user) return new Response('Not found', { status: 404 })
			const remote = await this.fetchRemoteActor(actorUri)
			const inboxUri = remote?.inboxUri ?? `${actorUri}/inbox`
			await this.ctx.db
				.insert(apFollowers)
				.values({
					userId: user.id,
					actorUri,
					inboxUri,
					sharedInboxUri: remote?.sharedInboxUri ?? null,
				})
				.onConflictDoUpdate({
					target: [apFollowers.userId, apFollowers.actorUri],
					set: {
						inboxUri,
						sharedInboxUri: remote?.sharedInboxUri ?? null,
						acceptedAt: new Date(),
					},
				})
			const localActor = this.actorIdFor(user.handle)
			await this.deliverSigned(user.id, `${localActor}#main-key`, inboxUri, {
				'@context': 'https://www.w3.org/ns/activitystreams',
				id: `${localActor}#accept-${randomUUID()}`,
				type: 'Accept',
				actor: localActor,
				object: activity,
			})
			return new Response('Accepted', { status: 202 })
		}

		if (activity.type === 'Undo' && record(activity.object) && activity.object.type === 'Follow') {
			if (activity.object.actor !== actorUri) return new Response('Actor mismatch', { status: 403 })
			const handle = targetHandleFromObj(activity.object.object)
			if (handle) {
				const user = await this.forum.findUserByHandle(handle)
				if (user) {
					await this.ctx.db
						.delete(apFollowers)
						.where(and(eq(apFollowers.userId, user.id), eq(apFollowers.actorUri, actorUri)))
				}
			}
			return new Response('Accepted', { status: 202 })
		}

		if (activity.type === 'Accept') {
			const followId =
				typeof activity.object === 'string'
					? activity.object
					: record(activity.object)
						? activity.object.id
						: null
			if (typeof followId !== 'string') return new Response('Missing follow ID', { status: 400 })
			// Older pending follows stored the actor pair but did not persist an activity ID.
			const embedded =
				record(activity.object) &&
				activity.object.type === 'Follow' &&
				activity.object.object === actorUri
					? targetHandleFromObj(activity.object.actor)
					: undefined
			const legacyUser = embedded ? await this.forum.findUserByHandle(embedded) : null
			const recipient = targetHandle ? await this.forum.findUserByHandle(targetHandle) : null
			if (targetHandle && !recipient) return new Response('Not found', { status: 404 })
			await this.ctx.db
				.update(apFollowing)
				.set({ status: 'accepted' })
				.where(
					and(
						or(
							eq(apFollowing.followId, followId),
							legacyUser
								? and(isNull(apFollowing.followId), eq(apFollowing.userId, legacyUser.id))
								: undefined,
						),
						eq(apFollowing.status, 'pending'),
						eq(apFollowing.actorUri, actorUri),
						recipient ? eq(apFollowing.userId, recipient.id) : undefined,
					),
				)
			return new Response('Accepted', { status: 202 })
		}

		if (activity.type === 'Create' && record(activity.object) && activity.object.type === 'Note') {
			const objId = activity.object.id
			if (
				typeof objId !== 'string' ||
				!publicHttpUrl(objId) ||
				new URL(objId).origin !== new URL(actorUri).origin ||
				activity.object.attributedTo !== actorUri
			) {
				return new Response('Invalid note ownership', { status: 403 })
			}
			const inReplyTo =
				typeof activity.object.inReplyTo === 'string' ? activity.object.inReplyTo : null
			let postId: string | null = null
			let threadId: string | null = null
			if (inReplyTo) {
				const m = /\/ap\/notes\/([^/]+)$/u.exec(inReplyTo)
				if (m?.[1] && isEntityId(m[1])) {
					const snap = await this.forum.postSnapshot(m[1])
					if (snap) {
						postId = snap.postId
						threadId = snap.threadId
					}
				}
			}
			await this.ctx.db
				.insert(apObjects)
				.values({
					objectUri: objId,
					postId,
					threadId,
					direction: 'inbound',
					actorUri,
				})
				.onConflictDoNothing()
			return new Response('Accepted', { status: 202 })
		}

		if (activity.type === 'Delete') {
			const objId =
				typeof activity.object === 'string'
					? activity.object
					: record(activity.object) && typeof activity.object.id === 'string'
						? activity.object.id
						: null
			if (objId) {
				await this.ctx.db
					.delete(apObjects)
					.where(
						and(
							eq(apObjects.objectUri, objId),
							eq(apObjects.actorUri, actorUri),
							eq(apObjects.direction, 'inbound'),
						),
					)
			}
			return new Response('Accepted', { status: 202 })
		}

		return new Response('Accepted', { status: 202 })
	}

	private async deliverSigned(
		userId: string,
		keyId: string,
		inboxUri: string,
		activity: unknown,
	): Promise<boolean> {
		const keys = await this.ensureKeys(userId)
		const payload = JSON.stringify(activity)
		let ok = false
		let errText: string | null = null
		try {
			const url = new URL(inboxUri)
			const headers = signRequestHeaders(url, 'POST', payload, keyId, keys.privateKeyPem)
			const res = await this.doFetch(inboxUri, {
				method: 'POST',
				headers: { ...headers, 'content-type': 'application/activity+json' },
				body: payload,
			})
			ok = res.ok
			if (!ok) errText = `HTTP ${res.status}`
			await res.body?.cancel()
		} catch (error) {
			errText = error instanceof Error ? error.message : String(error)
		}

		await this.ctx.db.insert(apDeliveries).values({
			inboxUri,
			activityJson: payload,
			attempts: 1,
			status: ok ? 'delivered' : 'failed',
			lastError: errText,
		})
		return ok
	}

	private async onPostWritten(event: PostAfterWriteEvent): Promise<void> {
		if (!this.ctx.config.enabled) return
		if (event.kind !== 'thread.created' && event.kind !== 'post.created') return
		const publicOk = await this.forum.locatePost(GUEST, event.postId)
		if (publicOk.isErr() || (await this.forum.anonymousThreadIds([event.threadId])).size) return
		const author = await this.forum.getUser(event.authorId)
		if (author.isErr()) return

		const actorUri = this.actorIdFor(author.value.handle)
		const noteId = `${this.origin()}/ap/notes/${event.postId}`
		await this.ctx.db
			.insert(apObjects)
			.values({
				objectUri: noteId,
				postId: event.postId,
				threadId: event.threadId,
				direction: 'outbound',
				actorUri,
			})
			.onConflictDoNothing()

		const followers = await this.ctx.db
			.select()
			.from(apFollowers)
			.where(eq(apFollowers.userId, event.authorId))
		if (followers.length === 0) return
		const inboxes = [
			...new Set(followers.map((follower) => follower.sharedInboxUri ?? follower.inboxUri)),
		]
		const activity = {
			'@context': 'https://www.w3.org/ns/activitystreams',
			id: `${noteId}/activity`,
			type: 'Create',
			actor: actorUri,
			published: event.createdAt,
			to: ['https://www.w3.org/ns/activitystreams#Public'],
			object: {
				id: noteId,
				type: 'Note',
				attributedTo: actorUri,
				content: `<p>${escapeHtml(event.body)}</p>`,
				published: event.createdAt,
				url: `${this.origin()}/t/${event.threadRef}`,
				to: ['https://www.w3.org/ns/activitystreams#Public'],
			},
		}
		await Promise.all(
			inboxes.map((inbox) =>
				this.deliverSigned(event.authorId, `${actorUri}#main-key`, inbox, activity),
			),
		)
	}

	private async getStatus(handle: string): Promise<ForumResult<StatusDto>> {
		const user = await this.forum.findUserByHandle(handle)
		if (!user) return Result.err(failure('not_found', 'entity.not_found', { entity: 'user' }))
		const [followers, following] = await Promise.all([
			this.ctx.db.select().from(apFollowers).where(eq(apFollowers.userId, user.id)),
			this.ctx.db.select().from(apFollowing).where(eq(apFollowing.userId, user.id)),
		])
		return Result.ok({
			enabled: this.ctx.config.enabled,
			fediverseHandle: `@${user.handle}@${this.domain()}`,
			actorUri: this.actorIdFor(user.handle),
			followersCount: followers.length,
			followingCount: following.length,
			followers: followers.map((follower) => ({
				actorUri: follower.actorUri,
				inboxUri: follower.inboxUri,
			})),
			following: following.map((target) => ({
				actorUri: target.actorUri,
				inboxUri: target.inboxUri,
				status: target.status,
			})),
		})
	}

	private async followRemote(
		principal: Principal,
		rawAcct: string,
	): Promise<ForumResult<ActorSummaryDto>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		if (!this.ctx.config.enabled) return Result.err(failure('forbidden', 'activitypub.disabled'))
		const cleaned = rawAcct.trim().replace(/^@/u, '')
		const parts = cleaned.split('@')
		const remoteHost = parts[1]?.toLowerCase()
		if (!parts[0] || !remoteHost) return Result.err(failure('invalid', 'request.invalid'))
		if (this.blockedSet().has(remoteHost)) {
			return Result.err(failure('forbidden', 'activitypub.blocked_domain'))
		}

		try {
			const wfRes = await this.doFetch(
				`https://${remoteHost}/.well-known/webfinger?resource=${encodeURIComponent(`acct:${cleaned}`)}`,
				{ headers: { accept: 'application/jrd+json, application/json' } },
			)
			if (!wfRes.ok) {
				await wfRes.body?.cancel()
				return Result.err(failure('unavailable', 'activitypub.remote_error'))
			}
			const wf: unknown = await wfRes.json()
			const links = record(wf) && Array.isArray(wf.links) ? wf.links : []
			const selfLink = links.find(
				(l) => record(l) && l.rel === 'self' && typeof l.href === 'string',
			)
			const actorUri = record(selfLink) && typeof selfLink.href === 'string' ? selfLink.href : null
			if (!actorUri) return Result.err(failure('unavailable', 'activitypub.remote_error'))

			const actor = await this.fetchRemoteActor(actorUri)
			if (!actor) return Result.err(failure('unavailable', 'activitypub.remote_error'))

			const me = await this.forum.getUser(userId)
			if (me.isErr()) return Result.err(me.error)
			const localActor = this.actorIdFor(me.value.handle)
			const followId = `${localActor}#follow-${randomUUID()}`
			await this.ctx.db
				.insert(apFollowing)
				.values({ userId, actorUri, followId, inboxUri: actor.inboxUri, status: 'pending' })
				.onConflictDoUpdate({
					target: [apFollowing.userId, apFollowing.actorUri],
					set: { followId, inboxUri: actor.inboxUri, status: 'pending' },
				})
			await this.deliverSigned(userId, `${localActor}#main-key`, actor.inboxUri, {
				'@context': 'https://www.w3.org/ns/activitystreams',
				id: followId,
				type: 'Follow',
				actor: localActor,
				object: actorUri,
			})
			return Result.ok({ actorUri, inboxUri: actor.inboxUri, status: 'pending' })
		} catch {
			return Result.err(failure('unavailable', 'activitypub.remote_error'))
		}
	}

	private async unfollowRemote(
		principal: Principal,
		actorUri: string,
	): Promise<ForumResult<UnfollowOutput>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		await this.ctx.db
			.delete(apFollowing)
			.where(and(eq(apFollowing.userId, userId), eq(apFollowing.actorUri, actorUri)))
		return Result.ok({ actorUri, unfollowed: true })
	}
}

export default ForumActivityPubPlugin
