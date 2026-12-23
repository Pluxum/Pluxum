import { createHash } from 'node:crypto'
import type { PluginRates, RateConsumeResult, RedisScriptDefinition } from '@pluxum/sdk'
import type pino from 'pino'
import { createRuntimeLogger, oncePerMinute } from '../observability/logger.ts'
import type { RedisManagerLike } from './redis.ts'

const SLIDING_WINDOW_LUA = `local key,limit,window,cost=KEYS[1],tonumber(ARGV[1]),tonumber(ARGV[2]),tonumber(ARGV[3])
local t=redis.call('TIME')
local now=tonumber(t[1])*1000+math.floor(tonumber(t[2])/1000)
local ws=math.floor(now/window)*window
local v=redis.call('HMGET',key,'ws','p','c')
local ps,prev,cur=tonumber(v[1]),tonumber(v[2]) or 0,tonumber(v[3]) or 0
if ps~=nil then
  local steps=math.floor((ws-ps)/window)
  if steps==1 then prev,cur=cur,0 elseif steps>=2 or steps<0 then prev,cur=0,0 end
else prev,cur=0,0 end
local used=cur*window+prev*(window-(now-ws))
local cap,costU=limit*window,cost*window
if costU<=cap-used then
  cur=cur+cost
  local rem=math.max(0,math.floor((cap-(used+costU))/window))
  local resetAt=cur>0 and ws+2*window or (prev>0 and ws+window or now)
  redis.call('HSET',key,'ws',tostring(ws),'p',tostring(prev),'c',tostring(cur))
  redis.call('PEXPIRE',key,math.max(1,resetAt-now))
  return {1,rem,resetAt,0}
end
local rem=math.max(0,math.floor((cap-used)/window))
local resetAt=cur>0 and ws+2*window or (prev>0 and ws+window or now)
local retry=1
if cost>limit then retry=math.max(1,resetAt-now)
else
  local def=costU-(cap-used)
  local w=prev>0 and math.ceil(def/prev) or -1
  if w>=0 and now+w<=ws+window then retry=math.max(1,w)
  else
    local extra=cur>0 and math.max(0,math.ceil((cur*window+costU-cap)/cur)) or 0
    retry=math.max(1,(ws+window+extra)-now)
  end
end
return {0,rem,resetAt,retry}`

const SLIDING_WINDOW_SCRIPT: RedisScriptDefinition<RateConsumeResult> = {
	name: 'pluxum.rates.sliding-window-counter',
	source: SLIDING_WINDOW_LUA,
	numberOfKeys: 1,
	decode(reply: unknown): RateConsumeResult {
		if (!Array.isArray(reply) || reply.length < 4) {
			throw new Error('Unexpected Redis rate limiter script reply')
		}
		return {
			allowed: Number(reply[0]) === 1,
			remaining: Number(reply[1]),
			resetAt: Number(reply[2]),
			retryAfterMs: Number(reply[3]),
		}
	},
}

interface MemoryBucketEntry {
	windowStart: number
	previous: number
	current: number
	expiresAt: number
}

function consumeMemory(
	store: Map<string, MemoryBucketEntry>,
	maxEntries: number,
	key: string,
	limit: number,
	windowMs: number,
	cost: number,
	now: number,
): RateConsumeResult {
	if (store.size > maxEntries / 2) {
		let swept = 0
		for (const [k, entry] of store) {
			if (entry.expiresAt <= now) store.delete(k)
			if (++swept >= 64) break
		}
	}
	const windowStart = Math.floor(now / windowMs) * windowMs
	const existing = store.get(key)
	let previous = 0
	let current = 0
	if (existing) {
		const steps = Math.floor((windowStart - existing.windowStart) / windowMs)
		if (steps === 0) ({ previous, current } = existing)
		else if (steps === 1) previous = existing.current
	}
	const usedUnits = current * windowMs + previous * (windowMs - (now - windowStart))
	const capacity = limit * windowMs
	const costUnits = cost * windowMs
	const resetAtOf = (cur: number) =>
		cur > 0 ? windowStart + 2 * windowMs : previous > 0 ? windowStart + windowMs : now
	if (costUnits <= capacity - usedUnits) {
		current += cost
		const remaining = Math.max(0, Math.floor((capacity - (usedUnits + costUnits)) / windowMs))
		const resetAt = resetAtOf(current)
		if (!existing && store.size >= maxEntries) {
			const oldest = store.keys().next()
			if (!oldest.done) store.delete(oldest.value)
		}
		store.set(key, { windowStart, previous, current, expiresAt: Math.max(now + 1, resetAt) })
		return { allowed: true, remaining, resetAt, retryAfterMs: 0 }
	}
	const remaining = Math.max(0, Math.floor((capacity - usedUnits) / windowMs))
	const resetAt = resetAtOf(current)
	let retryAfterMs = Math.max(1, resetAt - now)
	if (cost <= limit) {
		const deficit = costUnits - (capacity - usedUnits)
		const waitInWin = previous > 0 ? Math.ceil(deficit / previous) : -1
		if (waitInWin >= 0 && now + waitInWin <= windowStart + windowMs) {
			retryAfterMs = Math.max(1, waitInWin)
		} else {
			const intoNext =
				current > 0
					? Math.max(0, Math.ceil((current * windowMs + costUnits - capacity) / current))
					: 0
			retryAfterMs = Math.max(1, windowStart + windowMs + intoNext - now)
		}
	}
	return { allowed: false, remaining, resetAt, retryAfterMs }
}

export interface RuntimeRatesOptions {
	readonly redis?: RedisManagerLike
	readonly connectionId?: string
	readonly keyPrefix?: string
	readonly maxMemoryEntries?: number
	readonly logger?: pino.Logger
}

export class RuntimeRatesManager {
	private readonly redis?: RedisManagerLike
	private readonly connectionId: string
	private readonly keyPrefix: string
	private readonly maxMemoryEntries: number
	private readonly report: (error: unknown) => void
	private readonly memory = new Map<string, MemoryBucketEntry>()

	constructor(options: RuntimeRatesOptions = {}) {
		this.redis = options.redis
		this.connectionId = options.connectionId ?? 'rates'
		this.keyPrefix = options.keyPrefix ?? 'pluxum:rates:v1:'
		this.maxMemoryEntries = options.maxMemoryEntries ?? 10_000
		const logger = options.logger ?? createRuntimeLogger()
		this.report = oncePerMinute((error: unknown) =>
			logger.warn({ error }, 'Rate limit counted in this process: Redis failed'),
		)
	}

	forPlugin(pluginId: string): PluginRates {
		return {
			consume: async (key, limit, windowMs, cost = 1): Promise<RateConsumeResult> => {
				if (!Number.isInteger(limit) || limit < 0 || !Number.isFinite(windowMs) || windowMs <= 0) {
					throw new RangeError('Invalid rate limit parameters')
				}
				if (limit === 0) {
					return {
						allowed: false,
						remaining: 0,
						resetAt: Date.now() + windowMs,
						retryAfterMs: windowMs,
					}
				}
				const scopedKey = `${pluginId}:${key}`
				const redisClient = this.redis?.getClient(this.connectionId)
				if (this.redis && redisClient?.isOpen) {
					const redisKey = `${this.keyPrefix}${createHash('sha256').update(scopedKey, 'utf8').digest('hex')}`
					try {
						return await this.redis.evalScript(
							SLIDING_WINDOW_SCRIPT,
							{ keys: [redisKey], args: [String(limit), String(windowMs), String(cost)] },
							this.connectionId,
						)
					} catch (error) {
						this.report(error)
					}
				}
				return consumeMemory(
					this.memory,
					this.maxMemoryEntries,
					scopedKey,
					limit,
					windowMs,
					cost,
					Date.now(),
				)
			},
		}
	}
}
