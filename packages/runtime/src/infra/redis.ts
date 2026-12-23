import { createHash } from 'node:crypto'
import type { PluginRedis, RedisScriptDefinition } from '@pluxum/sdk'
import type pino from 'pino'
import { createClient } from 'redis'
import { createRuntimeLogger } from '../observability/logger.ts'

export interface RedisClient {
	readonly isOpen: boolean
	readonly isReady: boolean
	ping(): Promise<string>
	get(key: string): Promise<string | null>
	set(key: string, value: string, options?: { PX?: number }): Promise<string | null>
	unlink(keys: string | string[]): Promise<number>
	exists(key: string): Promise<number>
	scanIterator(options?: { MATCH?: string; COUNT?: number }): AsyncIterable<string[]>
	evalSha(sha: string, options?: { keys?: string[]; arguments?: string[] }): Promise<unknown>
	evalShaRo(sha: string, options?: { keys?: string[]; arguments?: string[] }): Promise<unknown>
	eval(script: string, options?: { keys?: string[]; arguments?: string[] }): Promise<unknown>
	evalRo(script: string, options?: { keys?: string[]; arguments?: string[] }): Promise<unknown>
	connect(): Promise<unknown>
	close(): Promise<void>
	destroy(): void
}

export interface RedisConnectionConfig {
	readonly id: string
	readonly url: string
	readonly database?: number
	readonly connectTimeoutMs?: number
	readonly commandQueueMaxLength?: number
	readonly disableOfflineQueue?: boolean
	readonly pingIntervalMs?: number
}

export class RedisUnavailableError extends Error {
	readonly connectionId: string
	constructor(connectionId: string, message?: string) {
		super(message ?? `Redis connection "${connectionId}" is unavailable`)
		this.name = 'RedisUnavailableError'
		this.connectionId = connectionId
	}
}

/** Parses JSON array from `REDIS_CONNECTIONS` environment variable. */
export function parseRedisConnectionsEnv(raw: string | undefined): RedisConnectionConfig[] {
	if (!raw || raw.trim() === '') return []
	const parsed: unknown = JSON.parse(raw)
	if (!Array.isArray(parsed)) throw new TypeError('REDIS_CONNECTIONS must be a JSON array')
	return parsed.flatMap((item): RedisConnectionConfig[] => {
		if (typeof item !== 'object' || item === null) return []
		const id = Reflect.get(item, 'id')
		const url = Reflect.get(item, 'url')
		if (typeof id !== 'string' || !id || typeof url !== 'string' || !url) {
			throw new TypeError('Each REDIS_CONNECTIONS entry must have string id and url')
		}
		const num = (k: string): number | undefined => {
			const v = Reflect.get(item, k)
			return typeof v === 'number' ? v : undefined
		}
		const bool = Reflect.get(item, 'disableOfflineQueue')
		return [
			{
				id,
				url,
				database: num('database'),
				connectTimeoutMs: num('connectTimeoutMs'),
				commandQueueMaxLength: num('commandQueueMaxLength'),
				disableOfflineQueue: typeof bool === 'boolean' ? bool : undefined,
				pingIntervalMs: num('pingIntervalMs'),
			},
		]
	})
}

export interface RedisManagerLike {
	readonly available: boolean
	connectionIds(): readonly string[]
	has(connectionId?: string): boolean
	getClient(connectionId?: string): RedisClient | undefined
	ping(connectionId?: string): Promise<number>
	evalScript<TResult = unknown>(
		script: RedisScriptDefinition<TResult>,
		input: Readonly<{ keys: readonly string[]; args: readonly string[] }>,
		connectionId?: string,
	): Promise<TResult>
	close(): Promise<void>
}

export class RuntimeRedisManager implements RedisManagerLike {
	private readonly configs: readonly RedisConnectionConfig[]
	private readonly clients = new Map<string, RedisClient>()
	private readonly scriptHashes = new WeakMap<RedisScriptDefinition, string>()
	private connected = false
	private readonly logger: pino.Logger

	constructor(configs: readonly RedisConnectionConfig[], logger = createRuntimeLogger()) {
		this.configs = configs
		this.logger = logger
	}

	get available(): boolean {
		return this.clients.size > 0
	}
	connectionIds(): readonly string[] {
		return this.configs.map((c) => c.id)
	}
	has(connectionId = 'default'): boolean {
		return this.configs.some((c) => c.id === connectionId)
	}
	getClient(connectionId = 'default'): RedisClient | undefined {
		return (
			this.clients.get(connectionId) ??
			(connectionId !== 'default' ? this.clients.get('default') : undefined)
		)
	}

	async connect(): Promise<void> {
		if (this.connected || this.configs.length === 0) {
			this.connected = true
			return
		}
		const opened: Array<[string, RedisClient]> = []
		try {
			await Promise.all(
				this.configs.map(async (cfg) => {
					const client = createClient({
						url: cfg.url,
						database: cfg.database ?? 0,
						name: `pluxum:${cfg.id}`,
						commandsQueueMaxLength: cfg.commandQueueMaxLength ?? 10_000,
						disableOfflineQueue: cfg.disableOfflineQueue ?? true,
						pingInterval:
							cfg.pingIntervalMs && cfg.pingIntervalMs > 0 ? cfg.pingIntervalMs : undefined,
						socket: { connectTimeout: cfg.connectTimeoutMs ?? 10_000 },
					})
					// A reconnecting client repeats its error; log each change of state once.
					let down = false
					client.on('error', (error: unknown) => {
						if (down) return
						down = true
						this.logger.warn({ connection: cfg.id, error }, 'Redis connection lost')
					})
					client.on('ready', () => {
						if (!down) return
						down = false
						this.logger.info({ connection: cfg.id }, 'Redis connection restored')
					})
					await client.connect()
					opened.push([cfg.id, client])
				}),
			)
			for (const [id, client] of opened) this.clients.set(id, client)
			this.connected = true
		} catch (error) {
			for (const [, client] of opened) client.destroy()
			throw error
		}
	}

	private requireClient(connectionId: string): RedisClient {
		const client = this.clients.get(connectionId)
		if (!client || !client.isOpen) throw new RedisUnavailableError(connectionId)
		return client
	}

	async ping(connectionId = 'default'): Promise<number> {
		const client = this.requireClient(connectionId)
		const start = performance.now()
		await client.ping()
		return Math.max(0, Math.round((performance.now() - start) * 100) / 100)
	}

	async evalScript<TResult = unknown>(
		script: RedisScriptDefinition<TResult>,
		input: Readonly<{ keys: readonly string[]; args: readonly string[] }>,
		connectionId = 'default',
	): Promise<TResult> {
		if (input.keys.length !== script.numberOfKeys) {
			throw new TypeError(
				`Redis script "${script.name}" expects ${script.numberOfKeys} key(s), got ${input.keys.length}`,
			)
		}
		const client = this.requireClient(connectionId)
		let sha = this.scriptHashes.get(script)
		if (!sha) {
			sha = createHash('sha1').update(script.source, 'utf8').digest('hex')
			this.scriptHashes.set(script, sha)
		}
		const evalOpts = { keys: [...input.keys], arguments: [...input.args] }
		let reply: unknown
		try {
			reply = script.readOnly
				? await client.evalShaRo(sha, evalOpts)
				: await client.evalSha(sha, evalOpts)
		} catch (error) {
			if (!(error instanceof Error && error.message.includes('NOSCRIPT'))) {
				if (error instanceof Error && !client.isReady)
					throw new RedisUnavailableError(connectionId, error.message)
				throw error
			}
			reply = script.readOnly
				? await client.evalRo(script.source, evalOpts)
				: await client.eval(script.source, evalOpts)
		}
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- untyped script caller expects raw reply
		return script.decode ? script.decode(reply) : (reply as TResult)
	}

	async close(): Promise<void> {
		const clients = [...this.clients.values()]
		this.clients.clear()
		this.connected = false
		await Promise.all(
			clients.map(async (client) => {
				try {
					if (client.isOpen) await client.close()
				} catch {
					client.destroy()
				}
			}),
		)
	}
}

export function createPluginRedisView(manager: RedisManagerLike, keyPrefix: string): PluginRedis {
	return {
		get available() {
			return manager.available
		},
		ping: (connectionId) => manager.ping(connectionId),
		evalScript: (script, input, connectionId) =>
			manager.evalScript(
				script,
				{ keys: input.keys.map((key) => `${keyPrefix}${key}`), args: input.args },
				connectionId,
			),
	}
}

export const NOOP_REDIS_MANAGER: RedisManagerLike = {
	available: false,
	connectionIds: () => [],
	has: () => false,
	getClient: () => undefined,
	ping: async (connectionId = 'default') => {
		throw new RedisUnavailableError(connectionId, 'Redis is not configured')
	},
	evalScript: async (_s, _i, connectionId = 'default') => {
		throw new RedisUnavailableError(connectionId, 'Redis is not configured')
	},
	close: async () => {},
}
