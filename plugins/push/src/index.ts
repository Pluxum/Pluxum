import { resolve } from 'node:path'
import type { ForumApiService } from '@pluxum/api'
import type { ForumAuth } from '@pluxum/auth'
import type { ForumResult } from '@pluxum/core'
import { failure, type ForumNotification, type NoticeKey, type Principal } from '@pluxum/domain'
import { definePlugin } from '@pluxum/sdk'
import { Result } from 'better-result'
import { and, desc, eq, notInArray } from 'drizzle-orm'
import { z } from 'zod'
import { pushSubscriptions, pushTables } from './database.ts'
import {
	generateVapidKeys,
	isPushEndpoint,
	sendPush,
	type PushTarget,
	type VapidKeys,
} from './webpush.ts'

export { pushSchema, pushTables, type PushTables } from './database.ts'
export { encryptPayload, generateVapidKeys, isPushEndpoint, vapidAuthorization } from './webpush.ts'

/** `src/` and `dist/` sit at the same depth, so one path serves both. */
export const PUSH_MIGRATIONS_DIR = resolve(import.meta.dirname, '../migrations')

/** The extension's ID: its segment of the ext ingress and its UI slot key. */
export const PUSH_EXT_ID = 'forum-push'
export const PUSH_CHANNEL_ID = 'forum-push.channel'

/** The secret record of the server's VAPID key pair. */
export const VAPID_KEYS_RECORD = 'vapid-keys'

/** A member's browsers beyond this many: the longest-subscribed one is dropped. */
export const SUBSCRIPTIONS_PER_USER = 20

/** How long a push service keeps trying to reach a browser that is offline. */
const TTL_SECONDS = 24 * 3600

export const PushLocale = z.enum(['zh-CN', 'en'])
export type PushLocale = z.infer<typeof PushLocale>

/** What a browser learns about push: whether the forum sends it, and whether this browser gets it. */
export const PushState = z.object({
	/** The server key a browser subscribes with; null while push cannot be sent. */
	publicKey: z.string().nullable(),
	subscribed: z.boolean(),
})
export type PushState = z.infer<typeof PushState>

const Endpoint = z.string().min(1).max(1024)
const Base64Url = (max: number) =>
	z
		.string()
		.min(1)
		.max(max)
		.regex(/^[A-Za-z0-9_-]+=*$/)
const SubscribeInput = z.object({
	endpoint: Endpoint,
	p256dh: Base64Url(128),
	auth: Base64Url(64),
	locale: PushLocale,
})
const EndpointInput = z.object({ endpoint: Endpoint })
const OptionalEndpointInput = z.object({ endpoint: Endpoint.optional() })

const TestResult = z.object({ sent: z.boolean() })

/** English titles; the Chinese one comes finished with each notification. */
const EN_TITLES: {
	[K in NoticeKey]: (params: Readonly<Record<string, string | number>>) => string
} = {
	'notice.reply.topic': (p) => `${p.actor} replied to your thread “${p.title}”`,
	'notice.reply.note': (p) => `${p.actor} replied to your note`,
	'notice.reply.in_topic': (p) => `${p.actor} replied to you in “${p.title}”`,
	'notice.reply.in_note': (p) => `${p.actor} replied to you in a note`,
	'notice.mention.in_topic': (p) => `${p.actor} mentioned you in “${p.title}”`,
	'notice.mention.in_note': (p) => `${p.actor} mentioned you in a note`,
	'notice.follow': (p) => `${p.actor} followed you`,
	'notice.accepted': (p) => `${p.actor} accepted your answer`,
	'notice.quoted': (p) => `${p.actor} reposted your post`,
	'notice.collection': (p) => `${p.actor} added to “${p.name}”`,
	'notice.message': (p) => `${p.actor} sent you a message`,
	'notice.annotated': (p) =>
		p.title ? `${p.actor} annotated your post in “${p.title}”` : `${p.actor} annotated your note`,
	'notice.forked': (p) => `${p.actor} forked “${p.title}” from your post`,
	'notice.capsule_unlocked': (p) =>
		p.title ? `Time capsule “${p.title}” unlocked` : 'A time capsule you follow unlocked',
	'notice.bounty_awarded': (p) => `${p.actor} awarded you ${p.amount} pts bounty in “${p.title}”`,
	'notice.trust_upgraded': (p) => `Trust level upgraded to TL${p.level}`,
}

function clip(text: string, max: number): string {
	const chars = Array.from(text)
	return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`
}

/** The message a service worker shows for a notification, in the subscription's language. */
export function pushMessage(
	notification: Pick<
		ForumNotification,
		'id' | 'title' | 'titleKey' | 'titleParams' | 'body' | 'path'
	>,
	locale: PushLocale,
): Readonly<{ title: string; body: string; url: string; tag: string }> {
	const english =
		locale === 'en' && notification.titleKey !== undefined
			? EN_TITLES[notification.titleKey](notification.titleParams ?? {})
			: undefined
	return {
		title: clip(english ?? notification.title, 160),
		body: clip(notification.body ?? '', 240),
		url: notification.path?.startsWith('/') === true ? notification.path : '/notifications',
		tag: notification.id,
	}
}

/**
 * Browser push notifications (Web Push with VAPID), as an extension of the forum. Every
 * notification the forum delivers also goes to each browser its recipient switched push on in,
 * worded in that browser's language. The server key pair is made on first start and kept in this
 * plugin's secrets. Contributes:
 * - a notification channel (`forum-push.channel`);
 * - `extActions` `state`, `subscribe`, `unsubscribe` and `test` under `/api/forum/ext/forum-push`;
 * - `uiSlots`: the switch in `user.profile.tabs` (own profile).
 *
 * Stopping it stops the notices; subscriptions stay stored and work again when it starts.
 */
export class ForumPushPlugin extends definePlugin({
	id: 'push',
	inject: ['forum', 'api', 'auth'],
	database: pushTables,
}) {
	private keys: VapidKeys | null = null
	private readonly sending = new Set<Promise<void>>()

	override async setup(): Promise<void> {
		await this.loadKeys()
		this.ctx.onDispose(async () => {
			while (this.sending.size > 0) {
				// oxlint-disable-next-line no-await-in-loop -- drain in-flight sends before closing DB.
				await Promise.allSettled(this.sending)
			}
		})
		this.forum.registerUserRemoval({
			id: `${PUSH_EXT_ID}.removal`,
			remove: async ({ userId }) => {
				await this.ctx.db.delete(pushSubscriptions).where(eq(pushSubscriptions.userId, userId))
			},
		})
		this.forum.registerNotificationChannel({
			id: PUSH_CHANNEL_ID,
			deliver: (notification) => this.deliver(notification),
		})
		this.forum.registerUiSlots({ id: PUSH_EXT_ID, slots: ['user.profile.tabs'] })
		this.registerActions(this.api)
	}

	private registerActions(api: ForumApiService): void {
		api.registerExtAction({
			extId: PUSH_EXT_ID,
			action: 'state',
			method: 'GET',
			login: false,
			input: OptionalEndpointInput,
			output: PushState,
			handle: ({ principal, input }) => this.state(principal, input.endpoint),
		})
		api.registerExtAction({
			extId: PUSH_EXT_ID,
			action: 'subscribe',
			method: 'POST',
			login: true,
			input: SubscribeInput,
			output: PushState,
			handle: ({ principal, input }) => this.subscribe(principal, input),
		})
		api.registerExtAction({
			extId: PUSH_EXT_ID,
			action: 'unsubscribe',
			method: 'POST',
			login: true,
			input: EndpointInput,
			output: PushState,
			handle: ({ principal, input }) => this.unsubscribe(principal, input.endpoint),
		})
		api.registerExtAction({
			extId: PUSH_EXT_ID,
			action: 'test',
			method: 'POST',
			login: true,
			input: EndpointInput,
			output: TestResult,
			handle: ({ principal, input }) => this.test(principal, input.endpoint),
		})
	}

	/** Outbound HTTP request; spied on in tests to stand in for the network. */
	sendHttp(url: string, init: RequestInit): Promise<Response> {
		return this.ctx.http.fetch(url, init)
	}

	/** The VAPID keys, made and saved on first use; null while secrets cannot be read. */
	private async loadKeys(): Promise<VapidKeys | null> {
		if (this.keys !== null) return this.keys
		try {
			const raw = await this.ctx.secrets.get(VAPID_KEYS_RECORD)
			if (raw !== null) {
				const parsed: unknown = JSON.parse(raw)
				if (isVapidKeys(parsed)) {
					this.keys = parsed
					return this.keys
				}
			}
			const made = generateVapidKeys()
			await this.ctx.secrets.set(VAPID_KEYS_RECORD, JSON.stringify(made))
			this.keys = made
		} catch (error) {
			this.ctx.log.warn('push keys unavailable; browser push is off until secrets are ready', {
				error,
			})
			return null
		}
		return this.keys
	}

	/** The contact push services get with each message: the forum's public address. */
	private subject(): string {
		const auth: ForumAuth = this.auth
		return auth.publicOrigin() ?? 'mailto:push@localhost'
	}

	private async state(
		principal: Principal,
		endpoint: string | undefined,
	): Promise<ForumResult<PushState>> {
		const keys = await this.loadKeys()
		if (principal.userId === null || endpoint === undefined) {
			return Result.ok({ publicKey: keys?.publicKey ?? null, subscribed: false })
		}
		const [row] = await this.ctx.db
			.select({ endpoint: pushSubscriptions.endpoint })
			.from(pushSubscriptions)
			.where(
				and(
					eq(pushSubscriptions.endpoint, endpoint),
					eq(pushSubscriptions.userId, principal.userId),
				),
			)
		return Result.ok({ publicKey: keys?.publicKey ?? null, subscribed: row !== undefined })
	}

	/** Saves a browser's subscription for the member; the same browser moves to whoever signed in last. */
	private async subscribe(
		principal: Principal,
		input: z.infer<typeof SubscribeInput>,
	): Promise<ForumResult<PushState>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const keys = await this.loadKeys()
		if (keys === null) return Result.err(failure('unavailable', 'request.invalid'))
		if (!isPushEndpoint(input.endpoint)) return Result.err(failure('invalid', 'request.invalid'))
		const { endpoint, p256dh, auth, locale } = input
		await this.ctx.db.transaction(async (tx) => {
			await tx
				.insert(pushSubscriptions)
				.values({ endpoint, userId, p256dh, auth, locale })
				.onConflictDoUpdate({
					target: pushSubscriptions.endpoint,
					set: { userId, p256dh, auth, locale, createdAt: new Date() },
				})
			const kept = tx
				.select({ endpoint: pushSubscriptions.endpoint })
				.from(pushSubscriptions)
				.where(eq(pushSubscriptions.userId, userId))
				.orderBy(desc(pushSubscriptions.createdAt))
				.limit(SUBSCRIPTIONS_PER_USER)
			await tx
				.delete(pushSubscriptions)
				.where(
					and(eq(pushSubscriptions.userId, userId), notInArray(pushSubscriptions.endpoint, kept)),
				)
		})
		return Result.ok({ publicKey: keys.publicKey, subscribed: true })
	}

	private async unsubscribe(
		principal: Principal,
		endpoint: string,
	): Promise<ForumResult<PushState>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		await this.ctx.db
			.delete(pushSubscriptions)
			.where(and(eq(pushSubscriptions.endpoint, endpoint), eq(pushSubscriptions.userId, userId)))
		return Result.ok({ publicKey: this.keys?.publicKey ?? null, subscribed: false })
	}

	/** Sends a sample notice to one of the member's browsers, and says whether the service took it. */
	private async test(
		principal: Principal,
		endpoint: string,
	): Promise<ForumResult<z.infer<typeof TestResult>>> {
		const userId = principal.userId
		if (userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const [row] = await this.ctx.db
			.select()
			.from(pushSubscriptions)
			.where(and(eq(pushSubscriptions.endpoint, endpoint), eq(pushSubscriptions.userId, userId)))
		if (row === undefined) return Result.err(failure('invalid', 'request.invalid'))
		const locale: PushLocale = row.locale === 'en' ? 'en' : 'zh-CN'
		const site = this.forum.site().name
		const sent = await this.sendTo(row, {
			title: site,
			body: locale === 'en' ? 'Notifications are on.' : '通知已开启',
			url: '/notifications',
			tag: 'forum-push-test',
		})
		return Result.ok({ sent })
	}

	private async deliver(notification: ForumNotification): Promise<void> {
		if ((await this.loadKeys()) === null) return
		const rows = await this.ctx.db
			.select()
			.from(pushSubscriptions)
			.where(eq(pushSubscriptions.userId, notification.recipientId))
		if (rows.length === 0) return
		// Push services can be slow; the forum does not wait for them.
		const job = Promise.allSettled(
			rows.map((row) =>
				this.sendTo(row, pushMessage(notification, row.locale === 'en' ? 'en' : 'zh-CN')),
			),
		).then(() => undefined)
		this.sending.add(job)
		void job.finally(() => this.sending.delete(job))
	}

	/** Sends one message to one browser; drops the subscription when the service says it is gone. */
	private async sendTo(
		target: PushTarget,
		message: Readonly<Record<string, string>>,
	): Promise<boolean> {
		const keys = this.keys
		if (keys === null) return false
		const { outcome, status } = await sendPush(
			target,
			Buffer.from(JSON.stringify(message)),
			keys,
			this.subject(),
			TTL_SECONDS,
			(url, init) => this.sendHttp(url, init),
		)
		if (outcome === 'gone') {
			await this.ctx.db
				.delete(pushSubscriptions)
				.where(eq(pushSubscriptions.endpoint, target.endpoint))
		} else if (outcome === 'failed') {
			this.ctx.log.warn('push service refused a message', {
				status,
				host: new URL(target.endpoint).host,
			})
		}
		return outcome === 'sent'
	}
}

export default ForumPushPlugin

function isVapidKeys(value: unknown): value is VapidKeys {
	return (
		typeof value === 'object' &&
		value !== null &&
		'publicKey' in value &&
		typeof value.publicKey === 'string' &&
		'privateKey' in value &&
		typeof value.privateKey === 'string'
	)
}
