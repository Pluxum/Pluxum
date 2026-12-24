import { Avatar, Style } from '@dicebear/core/lite'
import thumbs from '@dicebear/styles/thumbs.json' with { type: 'json' }
import type { Renderer } from '@takumi-rs/core'

/** Twice the largest size the forum shows an avatar at, and what an uploaded one is cut to. */
const PIXELS = 256

const style = new Style(thumbs)
let renderer: Promise<Renderer> | undefined

// Loaded with the first drawing: a platform the native module does not support still runs the
// forum, whose avatars are then the initials.
function loadRenderer(): Promise<Renderer> {
	renderer ??= import('@takumi-rs/core').then((takumi) => new takumi.Renderer())
	return renderer
}

/**
 * The default picture of an account: a DiceBear "Thumbs" drawing (CC0) seeded by the ID, as a PNG,
 * which mail clients show too.
 */
export async function drawAvatar(seed: string): Promise<Uint8Array<ArrayBuffer>> {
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
	return new Uint8Array(png)
}
