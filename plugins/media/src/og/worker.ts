import { readFile } from 'node:fs/promises'
import { isMainThread } from 'node:worker_threads'
import { Renderer, type ContainerNode } from '@takumi-rs/core'

export interface OgRenderRequest {
	readonly node: ContainerNode
	readonly width: number
	readonly height: number
	readonly fontFiles: readonly string[]
	readonly fontKey: string
}

interface CachedRenderer {
	readonly renderer: Renderer
	readonly fontFamilies: string[]
	readonly fontFamily: string
}

const MAX_CACHED_RENDERERS = 4
const RESOURCE_CACHE_BYTES = 16 * 1024 * 1024
const rendererCache = new Map<string, CachedRenderer>()

async function getRenderer(fontFiles: readonly string[], fontKey: string): Promise<CachedRenderer> {
	const cached = rendererCache.get(fontKey)
	if (cached) {
		rendererCache.delete(fontKey)
		rendererCache.set(fontKey, cached)
		return cached
	}

	const renderer = new Renderer({ cacheMaxBytes: RESOURCE_CACHE_BYTES })
	const buffers = await Promise.all(fontFiles.map((filePath) => readFile(filePath)))
	const registeredLists = await Promise.all(buffers.map((bytes) => renderer.registerFont(bytes)))
	const families: string[] = []
	for (const registered of registeredLists) {
		for (const family of registered) {
			if (!families.includes(family.name)) {
				families.push(family.name)
			}
		}
	}

	const fontFamily = [...new Set(families.map((name) => `"${name.replaceAll('"', '')}"`))]
		.concat('sans-serif')
		.join(', ')
	const entry: CachedRenderer = { renderer, fontFamilies: families, fontFamily }

	while (rendererCache.size >= MAX_CACHED_RENDERERS) {
		const oldest = rendererCache.keys().next().value
		if (oldest === undefined) break
		rendererCache.delete(oldest)
	}
	rendererCache.set(fontKey, entry)
	return entry
}

/** Renders a thread social card node tree to PNG inside the shared Tinypool worker. */
export async function renderOgCard(payload: {
	readonly args: readonly [OgRenderRequest]
}): Promise<Uint8Array> {
	if (isMainThread) {
		throw new Error('renderOgCard must execute inside a Worker thread')
	}
	const request = payload.args[0]
	const { renderer, fontFamilies, fontFamily } = await getRenderer(
		request.fontFiles,
		request.fontKey,
	)
	const root: ContainerNode =
		fontFamilies.length > 0
			? { ...request.node, style: { ...request.node.style, fontFamily } }
			: request.node
	const buffer = await renderer.render(root, {
		width: request.width,
		height: request.height,
		format: 'png',
		...(fontFamilies.length > 0 ? { fontFamilies: [...fontFamilies, 'sans-serif'] } : {}),
	})
	return new Uint8Array(buffer)
}
