import { Avatar, Style } from '@dicebear/core/lite'
import thumbs from '@dicebear/styles/thumbs.json' with { type: 'json' }
import type { Renderer } from '@takumi-rs/core'

/** Twice the largest size the forum shows an avatar at, and what an uploaded one is cut to. */
const PIXELS = 256
const CACHE_MAX = 256
const MAX_CONCURRENT_RENDERS = 4

const style = new Style(thumbs)
let renderer: Promise<Renderer> | undefined
const cache = new Map<string, Uint8Array<ArrayBuffer>>()
const inFlight = new Map<string, Promise<Uint8Array<ArrayBuffer>>>()
let activeRenders = 0
const renderQueue: Array<() => void> = []

function withRenderSlot<T>(task: () => Promise<T>): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const run = () => {
			activeRenders += 1
			task()
				.then(resolve, reject)
				.finally(() => {
					activeRenders -= 1
					renderQueue.shift()?.()
				})
		}
		if (activeRenders < MAX_CONCURRENT_RENDERS) run()
		else renderQueue.push(run)
	})
}

// Loaded with the first drawing: a platform the native module does not support still runs the
// forum, whose avatars are then the initials.
function loadRenderer(): Promise<Renderer> {
	renderer ??= import('@takumi-rs/core').then((takumi) => new takumi.Renderer())
	return renderer
}

/**
 * The default picture of an account: a DiceBear "Thumbs" drawing (CC0) seeded by the ID, as a PNG,
 * which mail clients show too. Deduplicated in flight, concurrency-limited, and LRU-cached so
 * repeated stand-in IDs do not re-render on every request.
 */
export async function drawAvatar(seed: string): Promise<Uint8Array<ArrayBuffer>> {
	const cached = cache.get(seed)
	if (cached !== undefined) {
		cache.delete(seed)
		cache.set(seed, cached)
		return new Uint8Array(cached)
	}
	let pending = inFlight.get(seed)
	if (pending === undefined) {
		pending = withRenderSlot(async () => {
			const svg = new Avatar(style, { seed }).toString()
			const png = await (
				await loadRenderer()
			).render(
				{
					type: 'image',
					src: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`,
					width: PIXELS,
					height: PIXELS,
				},
				{ width: PIXELS, height: PIXELS, format: 'png' },
			)
			const bytes = new Uint8Array(png)
			cache.set(seed, bytes)
			if (cache.size > CACHE_MAX) {
				const oldest = cache.keys().next().value
				if (oldest !== undefined) cache.delete(oldest)
			}
			return bytes
		}).finally(() => {
			inFlight.delete(seed)
		})
		inFlight.set(seed, pending)
	}
	return new Uint8Array(await pending)
}
