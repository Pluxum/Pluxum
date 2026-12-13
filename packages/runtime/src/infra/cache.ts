import type { PluginCache } from '@pluxum/sdk'
import { Keyv, KeyvBridgeAdapter, type KeyvBridgeStore } from 'keyv'
import { LRUCache } from 'lru-cache'
import type { RedisClient, RedisManagerLike } from './redis.ts'

export interface SyncLocalCache<T extends object> {
	get(key: string): T | undefined
	set(key: string, value: T): void
	delete(key: string): void
	clear(): void
	readonly size: number
}

/** Synchronous bounded LRU cache backed by `lru-cache` for hot in-process data. */
export function createLocalLruCache<T extends object>(maxEntries: number): SyncLocalCache<T> {
	const lru = new LRUCache<string, T>({ max: Math.max(1, maxEntries) })
	return {
		get: (key) => lru.get(key),
		set: (key, value) => {
			lru.set(key, value)
		},
		delete: (key) => {
			lru.delete(key)
		},
		clear: () => {
			lru.clear()
		},
		get size() {
			return lru.size
		},
	}
}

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
}

/** Plugin-namespaced async cache backed by `Keyv` + Redis or bounded `lru-cache`, failing open. */
export class RuntimeCacheManager {
	private readonly redis?: RedisManagerLike
	private readonly connectionId: string
	private readonly keyPrefix: string
	private readonly memoryMaxEntries: number
	private readonly stores = new Map<string, Keyv>()

	constructor(options: RuntimeCacheOptions = {}) {
		this.redis = options.redis
		this.connectionId = options.connectionId ?? 'cache'
		this.keyPrefix = options.keyPrefix ?? 'pluxum:cache:'
		this.memoryMaxEntries = options.memoryMaxEntries ?? 4_000
	}

	private getStore(pluginId: string): Keyv {
		const client = this.redis?.getClient(this.connectionId)
		if (client?.isOpen) {
			const kv = new Keyv({
				store: new KeyvBridgeAdapter(createRedisBridge(client, `${this.keyPrefix}${pluginId}:`)),
				useKeyPrefix: false,
			})
			kv.on('error', () => {})
			return kv
		}
		let mem = this.stores.get(pluginId)
		if (!mem) {
			mem = new Keyv({
				store: new KeyvBridgeAdapter(createMemoryBridge(this.memoryMaxEntries)),
				useKeyPrefix: false,
			})
			mem.on('error', () => {})
			this.stores.set(pluginId, mem)
		}
		return mem
	}

	forPlugin(pluginId: string): PluginCache {
		return {
			get: async <T = unknown>(key: string): Promise<T | undefined> => {
				try {
					return await this.getStore(pluginId).get<T>(key)
				} catch {
					return undefined
				}
			},
			set: async (key, value, ttlMs) => {
				try {
					await this.getStore(pluginId).set(key, value, ttlMs)
				} catch {}
			},
			delete: async (key) => {
				try {
					await this.getStore(pluginId).delete(key)
				} catch {}
			},
			clear: async () => {
				try {
					await this.getStore(pluginId).clear()
				} catch {}
			},
		}
	}

	async close(): Promise<void> {
		this.stores.clear()
	}
}
