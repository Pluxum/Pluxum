import type { PluginCache } from '@pluxum/sdk'
import { Keyv, KeyvBridgeAdapter, type KeyvBridgeStore } from 'keyv'
import { LRUCache } from 'lru-cache'
import type pino from 'pino'
import { createRuntimeLogger, oncePerMinute } from '../observability/logger.ts'
import type { RedisClient, RedisManagerLike } from './redis.ts'

function createMemoryBridge(maxEntries: number): KeyvBridgeStore {
	const lru = new LRUCache<string, string>({ max: Math.max(1, maxEntries) })
	return {
		async get(key) {
			return lru.get(key)
		},
		async set(key, value, ttl) {
			lru.set(key, String(value), { ttl: ttl && ttl > 0 ? ttl : undefined })
			return true
		},
		async delete(key) {
			return lru.delete(key)
		},
		async clear() {
			lru.clear()
		},
	}
}

function createRedisBridge(client: RedisClient, prefix: string): KeyvBridgeStore {
	const fullKey = (key: string): string => `${prefix}${key}`
	const globPattern = `${prefix.replace(/[*?[\]\\]/g, '\\$&')}*`
	return {
		async get(key) {
			return (await client.get(fullKey(key))) ?? undefined
		},
		async set(key, value, ttl) {
			const encoded = typeof value === 'string' ? value : JSON.stringify(value)
			if (ttl !== undefined) {
				if (ttl <= 0) {
					await client.unlink(fullKey(key))
					return true
				}
				await client.set(fullKey(key), encoded, { PX: ttl })
			} else {
				await client.set(fullKey(key), encoded)
			}
			return true
		},
		async delete(key) {
			return (await client.unlink(fullKey(key))) > 0
		},
		async clear() {
			const batch: string[] = []
			for await (const keys of client.scanIterator({ MATCH: globPattern, COUNT: 200 })) {
				batch.push(...(Array.isArray(keys) ? keys : [keys]))
				if (batch.length >= 200) await client.unlink(batch.splice(0, batch.length))
			}
			if (batch.length > 0) await client.unlink(batch)
		},
	}
}

export interface RuntimeCacheOptions {
	readonly redis?: RedisManagerLike
	readonly connectionId?: string
	readonly keyPrefix?: string
	readonly memoryMaxEntries?: number
	readonly logger?: pino.Logger
}

function wrapBridge(store: KeyvBridgeStore, report: (error: unknown) => void): Keyv {
	const kv = new Keyv({ store: new KeyvBridgeAdapter(store), useKeyPrefix: false })
	kv.on('error', report)
	return kv
}

/** Plugin-namespaced async cache backed by `Keyv` + Redis or bounded `lru-cache`, failing open. */
export class RuntimeCacheManager {
	private readonly redis?: RedisManagerLike
	private readonly connectionId: string
	private readonly keyPrefix: string
	private readonly memoryMaxEntries: number
	private readonly stores = new Map<string, Keyv>()
	private readonly redisStores = new WeakMap<RedisClient, Map<string, Keyv>>()
	/** The cache fails open, so this is the only sign that it is not working. */
	private readonly report: (error: unknown) => void

	constructor(options: RuntimeCacheOptions = {}) {
		this.redis = options.redis
		this.connectionId = options.connectionId ?? 'cache'
		this.keyPrefix = options.keyPrefix ?? 'pluxum:cache:'
		this.memoryMaxEntries = options.memoryMaxEntries ?? 4_000
		const logger = options.logger ?? createRuntimeLogger()
		this.report = oncePerMinute((error: unknown) =>
			logger.warn({ error }, 'Cache operation failed'),
		)
	}

	private getStore(pluginId: string): Keyv {
		const client = this.redis?.getClient(this.connectionId)
		if (client?.isOpen) {
			let byPlugin = this.redisStores.get(client)
			if (!byPlugin) {
				byPlugin = new Map()
				this.redisStores.set(client, byPlugin)
			}
			let kv = byPlugin.get(pluginId)
			if (!kv) {
				kv = wrapBridge(createRedisBridge(client, `${this.keyPrefix}${pluginId}:`), this.report)
				byPlugin.set(pluginId, kv)
			}
			return kv
		}
		let mem = this.stores.get(pluginId)
		if (!mem) {
			mem = wrapBridge(createMemoryBridge(this.memoryMaxEntries), this.report)
			this.stores.set(pluginId, mem)
		}
		return mem
	}

	forPlugin(pluginId: string): PluginCache {
		const failOpen = async <T>(op: (store: Keyv) => Promise<T>): Promise<T | undefined> => {
			try {
				return await op(this.getStore(pluginId))
			} catch (error) {
				this.report(error)
				return undefined
			}
		}
		return {
			get: <T = unknown>(key: string) => failOpen((s) => s.get<T>(key)),
			set: async (key, value, ttlMs) => {
				await failOpen((s) => s.set(key, value, ttlMs))
			},
			delete: async (key) => {
				await failOpen((s) => s.delete(key))
			},
			clear: async () => {
				await failOpen((s) => s.clear())
			},
		}
	}

	async close(): Promise<void> {
		this.stores.clear()
	}
}
