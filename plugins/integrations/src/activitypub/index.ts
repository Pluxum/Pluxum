import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import {
	publicHttpUrl,
	type ForumApiService,
	type ForumAuth,
	type ForumResult,
	type PostAfterWriteEvent,
} from '@pluxum/core'
import type { ForumApi } from '@pluxum/core/types'
import {
	errorDetail,
	escapeHtml,
	failure,
	GUEST,
	hideSpoilersInHtml,
	hideSpoilersInSource,
	isRecord,
	type Principal,
} from '@pluxum/domain'
import { definePlugin, type PluginHttpRequestInit } from '@pluxum/sdk'
import { Result } from 'better-result'
import { and, count, eq, isNull, lt, lte, or } from 'drizzle-orm'
import { z } from 'zod'
import { activitypubTables, apDeliveries, apFollowers, apFollowing, apKeys } from './database.ts'
import { generateActorKeyPair, signRequestHeaders, verifyRequestSignature } from './signatures.ts'

export {
	activitypubSchema,
	activitypubTables,
	apDeliveries,
	apFollowers,
	apFollowing,
	apKeys,
	type ActivityPubTables,
} from './database.ts'

const devMigrationsDir = resolve(import.meta.dirname, '../../migrations/activitypub')
const distMigrationsDir = resolve(import.meta.dirname, '../migrations/activitypub')
export const ACTIVITYPUB_MIGRATIONS_DIR = existsSync(distMigrationsDir)
	? distMigrationsDir
	: devMigrationsDir

export const ACTIVITYPUB_EXT_ID = 'forum-activitypub'
export const ACTIVITYPUB_HOOK_ID = 'forum-activitypub.federate'
export const ACTIVITYPUB_FOLLOW_NODE = 'activitypub.follow'
const AP_PRIVATE_KEY_PREFIX = 'ap-key:'
const MAX_FOLLOWERS_PER_USER = 500
const DELIVERY_MAX_ATTEMPTS = 8
const DELIVERY_CONCURRENCY = 4
const DELIVERY_RETENTION_MS = 7 * 86_400_000

export const ForumActivityPubConfig = z.object({
	enabled: z
		.boolean()
		.default(true)
		.meta({ title: '启用 ActivityPub 联邦', 'x-ui': { widget: 'switch' } }),
	publicOrigin: z.string().default('').meta({
		title: '对外公网 Origin（可选）',
		description: '留空沿用 Auth 公网地址',
	}),
	blockedDomains: z.string().default('').meta({ title: '屏蔽的远程实例域名（逗号分隔）' }),
})
export type ForumActivityPubConfig = z.infer<typeof ForumActivityPubConfig>

const ActorSummaryDto = z.object({
	actorUri: z.string(),
	inboxUri: z.string().optional(),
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

// Keep service type imports active so `@pluxum/sdk` `Services` augmentation stays visible.
type _RequiredServices = readonly [ForumApi, ForumApiService, ForumAuth]

/**
 * ActivityPub / Fediverse federation (`@pluxum/integrations`).
 * Exposes WebFinger, NodeInfo 2.0, ActivityStreams Actor/Outbox/Notes, RSA-2048 signed
 * inbox & persistent queued outbound deliveries, and keeps non-public category content strictly isolated.
 */
export class ForumActivityPubPlugin extends definePlugin({
	id: 'activitypub',
	inject: ['forum', 'api', 'auth'],
	config: ForumActivityPubConfig,
	database: activitypubTables,
}) {
	private draining = false
	private warnedNoOrigin = false

	/** Outbound HTTP request; can be spied on / replaced in tests. */
	sendHttp(url: string, init?: PluginHttpRequestInit): Promise<Response> {
		return this.ctx.http.fetch(url, init)
	}

	private doFetch(url: string, init?: PluginHttpRequestInit): Promise<Response> {
		return this.sendHttp(url, init)
	}

	override async setup(): Promise<void> {
		this.forum.registerPermissions({
			id: ACTIVITYPUB_EXT_ID,
			label: '联邦社交',
			nodes: [
				{
					node: ACTIVITYPUB_FOLLOW_NODE,
					label: '跨站关注',
					description: '关注或取消关注其他联邦实例账号',
					default: 'member',
					contextual: false,
				},
			],
		})
		this.forum.registerUserRemoval({
			id: `${ACTIVITYPUB_EXT_ID}.removal`,
			remove: async ({ userId }) => {
				await this.ctx.db.transaction(async (tx) => {
					await tx.delete(apKeys).where(eq(apKeys.userId, userId))
					await tx.delete(apFollowers).where(eq(apFollowers.userId, userId))
					await tx.delete(apFollowing).where(eq(apFollowing.userId, userId))
				})
				await this.ctx.secrets.delete(`${AP_PRIVATE_KEY_PREFIX}${userId}`).catch(() => undefined)
			},
		})
		if (this.ctx.config.enabled) {
			this.forum.registerUiSlots({
				id: ACTIVITYPUB_EXT_ID,
				slots: ['user.profile.tabs'],
			})
			this.forum.registerPostHook({
				id: ACTIVITYPUB_HOOK_ID,
				afterWrite: (event) => this.onPostWritten(event),
			})
		}
		await this.ctx.jobs.every('1m', 'ap-deliveries', () => this.drainDeliveries())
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
			handle: ({ principal, input }) => this.getStatus(principal, input.handle),
		})
		this.api.registerExtAction({
			extId: ACTIVITYPUB_EXT_ID,
			action: 'follow',
			method: 'POST',
			login: true,
			rate: { limit: 20, windowSeconds: 3600, bucket: 'actions' },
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

	private configuredOrigin(): string | null {
		const raw = this.ctx.config.publicOrigin.trim() || this.auth.publicOrigin() || ''
		if (raw === '') return null
		try {
			const parsed = new URL(raw)
			if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
			return parsed.origin
		} catch {
			return null
		}
	}

	private isEnabled(): boolean {
		if (!this.ctx.config.enabled) return false
		if (this.configuredOrigin() === null) {
			if (!this.warnedNoOrigin) {
				this.warnedNoOrigin = true
				this.ctx.log.warn('ActivityPub disabled: no publicOrigin is configured')
			}
			return false
		}
		return true
	}

	private origin(): string {
		return this.configuredOrigin() ?? ''
	}

	private domain(): string {
		const origin = this.configuredOrigin()
		if (origin === null) return ''
		return new URL(origin).host
	}

	private blockedDomains(): string[] {
		return this.ctx.config.blockedDomains
			.split(',')
			.map((s) =>
				s
					.trim()
					.toLowerCase()
					.replace(/^\.+|\.+$/gu, ''),
			)
			.filter(Boolean)
	}

	/** Matches exact hostname or any subdomain against the blocklist. */
	private isBlocked(hostOrUri: string): boolean {
		const blocked = this.blockedDomains()
		if (blocked.length === 0) return false
		let hostname: string
		try {
			hostname = (
				hostOrUri.includes('://') ? new URL(hostOrUri) : new URL(`https://${hostOrUri}`)
			).hostname.toLowerCase()
		} catch {
			return true
		}
		return blocked.some((entry) => hostname === entry || hostname.endsWith(`.${entry}`))
	}

	private async ensureKeys(
		userId: string,
	): Promise<Readonly<{ publicKeyPem: string; privateKeyPem: string }>> {
		const secretKey = `${AP_PRIVATE_KEY_PREFIX}${userId}`
		const [existing] = await this.ctx.db.select().from(apKeys).where(eq(apKeys.userId, userId))
		if (existing) {
			const storedSecret = await this.ctx.secrets.get(secretKey).catch(() => null)
			if (storedSecret !== null && storedSecret !== '') {
				return { publicKeyPem: existing.publicKeyPem, privateKeyPem: storedSecret }
			}
			// One-time migration from legacy plaintext column to encrypted ctx.secrets.
			if (existing.privateKeyPem !== '' && existing.privateKeyPem !== 'stored-in-secrets') {
				await this.ctx.secrets.set(secretKey, existing.privateKeyPem).catch(() => undefined)
				await this.ctx.db
					.update(apKeys)
					.set({ privateKeyPem: 'stored-in-secrets' })
					.where(eq(apKeys.userId, userId))
				return { publicKeyPem: existing.publicKeyPem, privateKeyPem: existing.privateKeyPem }
			}
		}
		const pair = await generateActorKeyPair()
		await this.ctx.secrets.set(secretKey, pair.privateKeyPem)
		await this.ctx.db
			.insert(apKeys)
			.values({ userId, publicKeyPem: pair.publicKeyPem, privateKeyPem: 'stored-in-secrets' })
			.onConflictDoNothing()
		const [stored] = await this.ctx.db.select().from(apKeys).where(eq(apKeys.userId, userId))
		if (stored && stored.publicKeyPem !== pair.publicKeyPem) {
			const winner = await this.ctx.secrets.get(secretKey)
			if (winner) return { publicKeyPem: stored.publicKeyPem, privateKeyPem: winner }
		}
		return pair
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
		if (!this.isEnabled()) {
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
		if (!this.isEnabled()) {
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
			const items = posts.map((p) => this.createNoteActivity(actorUri, p))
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
				...this.noteObject(actorUri, snap),
			})
		}

		return null
	}

	private noteObject(
		actorUri: string,
		post: Readonly<{
			postId: string
			body: string
			bodyHtml?: string
			threadRef: string
			createdAt?: string
		}>,
	) {
		const content =
			post.bodyHtml !== undefined
				? hideSpoilersInHtml(post.bodyHtml)
				: `<p>${escapeHtml(hideSpoilersInSource(post.body))}</p>`
		return {
			id: `${this.origin()}/ap/notes/${post.postId}`,
			type: 'Note' as const,
			attributedTo: actorUri,
			content,
			...(post.createdAt === undefined ? {} : { published: post.createdAt }),
			url: `${this.origin()}/t/${post.threadRef}`,
			to: ['https://www.w3.org/ns/activitystreams#Public'],
		}
	}

	private createNoteActivity(
		actorUri: string,
		post: Readonly<{
			postId: string
			body: string
			bodyHtml?: string
			threadRef: string
			createdAt: string
		}>,
	) {
		const object = this.noteObject(actorUri, post)
		return {
			id: `${object.id}/activity`,
			type: 'Create' as const,
			actor: actorUri,
			published: post.createdAt,
			to: ['https://www.w3.org/ns/activitystreams#Public'],
			object,
		}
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
			if (!isRecord(json) || json.id !== actorUrl) return null
			const pk = json.publicKey
			if (
				isRecord(pk) &&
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
				!isRecord(json) ||
				json.id !== actorUri ||
				typeof json.inbox !== 'string' ||
				!publicHttpUrl(json.inbox)
			) {
				return null
			}
			const endpoints = isRecord(json.endpoints) ? json.endpoints : null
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
			!isRecord(activity) ||
			typeof activity.type !== 'string' ||
			typeof activity.actor !== 'string'
		) {
			return Response.json({ error: 'invalid activity' }, { status: 400 })
		}
		const actorUri = activity.actor
		try {
			new URL(actorUri)
		} catch {
			return Response.json({ error: 'invalid actor URI' }, { status: 400 })
		}
		if (this.isBlocked(actorUri)) {
			return Response.json({ error: 'blocked domain' }, { status: 403 })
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
				typeof obj === 'string' ? obj : isRecord(obj) && typeof obj.id === 'string' ? obj.id : ''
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
			const [existingCount] = await this.ctx.db
				.select({ value: count() })
				.from(apFollowers)
				.where(eq(apFollowers.userId, user.id))
			if ((existingCount?.value ?? 0) >= MAX_FOLLOWERS_PER_USER) {
				const [already] = await this.ctx.db
					.select({ actorUri: apFollowers.actorUri })
					.from(apFollowers)
					.where(and(eq(apFollowers.userId, user.id), eq(apFollowers.actorUri, actorUri)))
				if (!already) return new Response('Too many followers', { status: 429 })
			}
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
			await this.enqueueDelivery(user.id, `${localActor}#main-key`, inboxUri, {
				'@context': 'https://www.w3.org/ns/activitystreams',
				id: `${localActor}#accept-${randomUUID()}`,
				type: 'Accept',
				actor: localActor,
				object: activity,
			})
			return new Response('Accepted', { status: 202 })
		}

		if (
			activity.type === 'Undo' &&
			isRecord(activity.object) &&
			activity.object.type === 'Follow'
		) {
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
					: isRecord(activity.object)
						? activity.object.id
						: null
			if (typeof followId !== 'string') return new Response('Missing follow ID', { status: 400 })
			// Older pending follows stored the actor pair but did not persist an activity ID.
			const embedded =
				isRecord(activity.object) &&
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

		return new Response('Accepted', { status: 202 })
	}

	private async enqueueDelivery(
		userId: string,
		keyId: string,
		inboxUri: string,
		activity: unknown,
	): Promise<void> {
		if (this.isBlocked(inboxUri)) return
		await this.ctx.db.insert(apDeliveries).values({
			userId,
			keyId,
			inboxUri,
			activityJson: JSON.stringify(activity),
			attempts: 0,
			status: 'pending',
			nextAttemptAt: new Date(),
		})
		void this.drainDeliveries()
	}

	private async drainDeliveries(): Promise<void> {
		if (this.draining) return
		this.draining = true
		try {
			const now = new Date()
			const cleanupCutoff = new Date(now.getTime() - DELIVERY_RETENTION_MS)
			await this.ctx.db
				.delete(apDeliveries)
				.where(
					and(
						or(eq(apDeliveries.status, 'delivered'), eq(apDeliveries.status, 'dead')),
						lt(apDeliveries.updatedAt, cleanupCutoff),
					),
				)
			const due = await this.ctx.db
				.select()
				.from(apDeliveries)
				.where(and(eq(apDeliveries.status, 'pending'), lte(apDeliveries.nextAttemptAt, now)))
				.limit(DELIVERY_CONCURRENCY * 4)
			for (let offset = 0; offset < due.length; offset += DELIVERY_CONCURRENCY) {
				const batch = due.slice(offset, offset + DELIVERY_CONCURRENCY)
				// oxlint-disable-next-line no-await-in-loop -- intentional concurrency cap.
				await Promise.allSettled(batch.map((row) => this.attemptDelivery(row)))
			}
		} finally {
			this.draining = false
		}
	}

	private async attemptDelivery(row: typeof apDeliveries.$inferSelect): Promise<void> {
		if (this.isBlocked(row.inboxUri)) {
			await this.ctx.db
				.update(apDeliveries)
				.set({ status: 'dead', lastError: 'blocked domain', updatedAt: new Date() })
				.where(eq(apDeliveries.id, row.id))
			return
		}
		if (!row.userId || !row.keyId) {
			await this.ctx.db
				.update(apDeliveries)
				.set({ status: 'dead', lastError: 'missing signer', updatedAt: new Date() })
				.where(eq(apDeliveries.id, row.id))
			return
		}
		let ok = false
		let errText: string | null = null
		try {
			const keys = await this.ensureKeys(row.userId)
			const url = new URL(row.inboxUri)
			const headers = signRequestHeaders(
				url,
				'POST',
				row.activityJson,
				row.keyId,
				keys.privateKeyPem,
			)
			const res = await this.doFetch(row.inboxUri, {
				method: 'POST',
				headers: { ...headers, 'content-type': 'application/activity+json' },
				body: row.activityJson,
			})
			ok = res.ok
			if (!ok) errText = `HTTP ${res.status}`
			await res.body?.cancel()
		} catch (error) {
			errText = error instanceof Error ? error.message : String(error)
		}

		const nextAttemptCount = row.attempts + 1
		if (ok) {
			await this.ctx.db
				.update(apDeliveries)
				.set({
					attempts: nextAttemptCount,
					status: 'delivered',
					lastError: null,
					updatedAt: new Date(),
				})
				.where(eq(apDeliveries.id, row.id))
			return
		}
		const dead = nextAttemptCount >= DELIVERY_MAX_ATTEMPTS
		const delayMs = Math.min(6 * 3_600_000, 30_000 * 2 ** (nextAttemptCount - 1))
		await this.ctx.db
			.update(apDeliveries)
			.set({
				attempts: nextAttemptCount,
				status: dead ? 'dead' : 'pending',
				lastError: (errText ?? 'delivery failed').slice(0, 200),
				nextAttemptAt: new Date(Date.now() + delayMs),
				updatedAt: new Date(),
			})
			.where(eq(apDeliveries.id, row.id))
	}

	private async fanOutActivity(
		authorId: string,
		actorUri: string,
		activity: unknown,
	): Promise<void> {
		const followers = await this.ctx.db
			.select()
			.from(apFollowers)
			.where(eq(apFollowers.userId, authorId))
		const inboxes = [
			...new Set(
				followers
					.map((follower) => follower.sharedInboxUri ?? follower.inboxUri)
					.filter((uri) => !this.isBlocked(uri)),
			),
		]
		if (inboxes.length === 0) return
		const keyId = `${actorUri}#main-key`
		const activityJson = JSON.stringify(activity)
		await this.ctx.db.insert(apDeliveries).values(
			inboxes.map((inboxUri) => ({
				userId: authorId,
				keyId,
				inboxUri,
				activityJson,
				attempts: 0,
				status: 'pending',
				nextAttemptAt: new Date(),
			})),
		)
		void this.drainDeliveries()
	}

	private async onPostWritten(event: PostAfterWriteEvent): Promise<void> {
		if (!this.isEnabled()) return
		const author = await this.forum.getUser(event.authorId)
		if (author.isErr()) return
		const actorUri = this.actorIdFor(author.value.handle)

		if (event.kind === 'post.deleted') {
			const noteId = `${this.origin()}/ap/notes/${event.postId}`
			await this.fanOutActivity(event.authorId, actorUri, {
				'@context': 'https://www.w3.org/ns/activitystreams',
				id: `${noteId}#delete-${randomUUID()}`,
				type: 'Delete',
				actor: actorUri,
				object: noteId,
			})
			return
		}
		if (event.kind === 'thread.deleted') {
			const noteId = `${this.origin()}/ap/notes/${event.threadId}`
			await this.fanOutActivity(event.authorId, actorUri, {
				'@context': 'https://www.w3.org/ns/activitystreams',
				id: `${noteId}#delete-${randomUUID()}`,
				type: 'Delete',
				actor: actorUri,
				object: noteId,
			})
			return
		}
		if (event.kind === 'thread.updated') {
			const noteId = `${this.origin()}/ap/notes/${event.postId}`
			const publicOk = await this.forum.locatePost(GUEST, event.postId)
			if (
				event.anonymous ||
				publicOk.isErr() ||
				(await this.forum.anonymousThreadIds([event.threadId])).size
			) {
				await this.fanOutActivity(event.authorId, actorUri, {
					'@context': 'https://www.w3.org/ns/activitystreams',
					id: `${noteId}#delete-${randomUUID()}`,
					type: 'Delete',
					actor: actorUri,
					object: noteId,
				})
				return
			}
			const object = this.noteObject(actorUri, event)
			await this.fanOutActivity(event.authorId, actorUri, {
				'@context': 'https://www.w3.org/ns/activitystreams',
				id: `${object.id}#update-${randomUUID()}`,
				type: 'Update',
				actor: actorUri,
				to: ['https://www.w3.org/ns/activitystreams#Public'],
				object,
			})
			return
		}
		if (event.kind === 'post.updated') {
			const publicOk = await this.forum.locatePost(GUEST, event.postId)
			if (publicOk.isErr() || (await this.forum.anonymousThreadIds([event.threadId])).size) return
			const object = this.noteObject(actorUri, event)
			await this.fanOutActivity(event.authorId, actorUri, {
				'@context': 'https://www.w3.org/ns/activitystreams',
				id: `${object.id}#update-${randomUUID()}`,
				type: 'Update',
				actor: actorUri,
				to: ['https://www.w3.org/ns/activitystreams#Public'],
				object,
			})
			return
		}

		// thread.created / post.created
		const publicOk = await this.forum.locatePost(GUEST, event.postId)
		if (publicOk.isErr() || (await this.forum.anonymousThreadIds([event.threadId])).size) return
		const activity = {
			'@context': 'https://www.w3.org/ns/activitystreams',
			...this.createNoteActivity(actorUri, event),
		}
		await this.fanOutActivity(event.authorId, actorUri, activity)
	}

	private async getStatus(principal: Principal, handle: string): Promise<ForumResult<StatusDto>> {
		const user = await this.forum.findUserByHandle(handle)
		if (!user) return Result.err(failure('not_found', 'entity.not_found', { entity: 'user' }))
		const isSelf = principal.userId === user.id
		const [followers, following] = await Promise.all([
			this.ctx.db.select().from(apFollowers).where(eq(apFollowers.userId, user.id)),
			this.ctx.db
				.select()
				.from(apFollowing)
				.where(
					isSelf
						? eq(apFollowing.userId, user.id)
						: and(eq(apFollowing.userId, user.id), eq(apFollowing.status, 'accepted')),
				),
		])
		return Result.ok({
			enabled: this.isEnabled(),
			fediverseHandle: `@${user.handle}@${this.domain()}`,
			actorUri: this.actorIdFor(user.handle),
			followersCount: followers.length,
			followingCount: following.length,
			followers: isSelf
				? followers.map((follower) => ({
						actorUri: follower.actorUri,
						inboxUri: follower.inboxUri,
					}))
				: followers.map((follower) => ({ actorUri: follower.actorUri })),
			following: isSelf
				? following.map((target) => ({
						actorUri: target.actorUri,
						inboxUri: target.inboxUri,
						status: target.status,
					}))
				: following.map((target) => ({ actorUri: target.actorUri, status: target.status })),
		})
	}

	private async followRemote(
		principal: Principal,
		rawAcct: string,
	): Promise<ForumResult<ActorSummaryDto>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		if (!this.forum.can(principal, ACTIVITYPUB_FOLLOW_NODE)) {
			return Result.err(failure('forbidden', 'permission.denied'))
		}
		if (!this.isEnabled()) return Result.err(failure('forbidden', 'activitypub.disabled'))
		const cleaned = rawAcct.trim().replace(/^@/u, '')
		const parts = cleaned.split('@')
		const rawHost = parts[1]?.toLowerCase()
		if (!parts[0] || !rawHost) return Result.err(failure('invalid', 'request.invalid'))
		let remoteHostname: string
		try {
			const parsed = new URL(`https://${rawHost}`)
			if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') {
				return Result.err(failure('invalid', 'request.invalid'))
			}
			remoteHostname = parsed.hostname.toLowerCase()
		} catch {
			return Result.err(failure('invalid', 'request.invalid'))
		}
		if (this.isBlocked(remoteHostname)) {
			return Result.err(failure('forbidden', 'activitypub.blocked_domain'))
		}

		try {
			const wfRes = await this.doFetch(
				`https://${remoteHostname}/.well-known/webfinger?resource=${encodeURIComponent(`acct:${cleaned}`)}`,
				{ headers: { accept: 'application/jrd+json, application/json' } },
			)
			if (!wfRes.ok) {
				await wfRes.body?.cancel()
				return Result.err(failure('unavailable', 'activitypub.remote_error'))
			}
			const wf: unknown = await wfRes.json()
			const links = isRecord(wf) && Array.isArray(wf.links) ? wf.links : []
			const selfLink = links.find(
				(l) => isRecord(l) && l.rel === 'self' && typeof l.href === 'string',
			)
			const actorUri =
				isRecord(selfLink) && typeof selfLink.href === 'string' ? selfLink.href : null
			if (!actorUri) return Result.err(failure('unavailable', 'activitypub.remote_error'))
			if (this.isBlocked(actorUri)) {
				return Result.err(failure('forbidden', 'activitypub.blocked_domain'))
			}

			const actor = await this.fetchRemoteActor(actorUri)
			if (!actor) return Result.err(failure('unavailable', 'activitypub.remote_error'))
			if (this.isBlocked(actor.inboxUri)) {
				return Result.err(failure('forbidden', 'activitypub.blocked_domain'))
			}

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
			await this.enqueueDelivery(userId, `${localActor}#main-key`, actor.inboxUri, {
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
		const deleted = await this.ctx.db
			.delete(apFollowing)
			.where(and(eq(apFollowing.userId, userId), eq(apFollowing.actorUri, actorUri)))
			.returning()
		const row = deleted[0]
		if (!row) return Result.ok({ actorUri, unfollowed: false })
		const me = await this.forum.getUser(userId)
		if (me.isOk()) {
			const localActor = this.actorIdFor(me.value.handle)
			await this.enqueueDelivery(userId, `${localActor}#main-key`, row.inboxUri, {
				'@context': 'https://www.w3.org/ns/activitystreams',
				id: `${localActor}#undo-${randomUUID()}`,
				type: 'Undo',
				actor: localActor,
				object: {
					id: row.followId ?? `${localActor}#follow-${actorUri}`,
					type: 'Follow',
					actor: localActor,
					object: actorUri,
				},
			})
		}
		return Result.ok({ actorUri, unfollowed: true })
	}
}

export default ForumActivityPubPlugin
