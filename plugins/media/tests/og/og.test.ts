import { existsSync } from 'node:fs'
import {
	ForumApiPlugin,
	type Authentication,
	type ForumAuth,
	CORE_MIGRATIONS_DIR,
	ForumCorePlugin,
} from '@pluxum/core'
import type { MetaDto } from '@pluxum/domain'
import { createPgliteRuntimeDatabase, PluxumRuntime, RuntimeWorkersManager } from '@pluxum/runtime'
import { createIngressPlugin, createPluxumHttpApp } from '@pluxum/runtime/http'
import { definePlugin } from '@pluxum/sdk'
import { afterEach, describe, expect, it } from 'vitest'
import { ForumOgPlugin, OG_EXT_ID, OG_WORKER_FILE } from '../../src/index.ts'

function threadCardPath(threadRef: string): string {
	return `/api/forum/ext/${OG_EXT_ID}/files/${encodeURIComponent(threadRef)}.png`
}

class FakeAuth extends definePlugin({ id: 'auth', provides: 'auth' }) {
	override setup(): ForumAuth {
		const fake = {
			authenticate: (request: Request): Promise<Authentication> => {
				const userId = request.headers.get('x-test-user')
				return Promise.resolve(
					userId === null ? { status: 'guest' } : { status: 'authenticated', userId },
				)
			},
			allowsOrigin: (request: Request) => !request.headers.has('origin'),
			loginAvailable: () => false,
			passwordLoginAvailable: () => false,
			providerLabel: () => null,
			providerLabelI18n: () => undefined,
		}
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only what these routes call
		return fake as unknown as ForumAuth
	}
}

const FONT = [
	'/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
	'/usr/share/fonts/dejavu/DejaVuSans.ttf',
].find((path) => existsSync(path))

/** Width and height from a PNG's IHDR chunk. */
function pngSize(bytes: Uint8Array): [number, number] {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
	return [view.getUint32(16), view.getUint32(20)]
}

const origFontFiles = process.env.FONT_FILES

afterEach(() => {
	if (origFontFiles === undefined) delete process.env.FONT_FILES
	else process.env.FONT_FILES = origFontFiles
})

describe('forum og plugin', () => {
	it('serves a thread card PNG via tinypool worker as a guest sees it, with an ETag', async () => {
		if (FONT) process.env.FONT_FILES = JSON.stringify([FONT])
		else delete process.env.FONT_FILES

		const db = await createPgliteRuntimeDatabase()
		const workers = new RuntimeWorkersManager({ entries: { og: OG_WORKER_FILE }, maxThreads: 1 })
		const runtime = new PluxumRuntime({
			db,
			workers,
		})
		const { app, ingress } = createPluxumHttpApp({ runtime })
		runtime.registerBuiltIn(createIngressPlugin(ingress))
		runtime.registerBuiltIn(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
		runtime.registerBuiltIn(FakeAuth)
		runtime.registerBuiltIn(ForumApiPlugin)
		runtime.registerBuiltIn(ForumOgPlugin)

		try {
			await runtime.startAll()
			const core = runtime.getService('forum')
			if (!core) throw new Error('the forum service is not active')
			const adminUser = (
				await core.ensureUser({ subject: 'test:admin', displayName: 'Admin' })
			).unwrap()
			;(await core.grantRole(adminUser.id, 'admin')).unwrap()
			const admin = await core.principalOf(adminUser.id)
			const category = (await core.createCategory(admin, { name: 'Help', slug: 'help' })).unwrap()
			const thread = (
				await core.createThread(admin, { categoryId: category.id, title: 'How?', body: 'question' })
			).unwrap()

			const fetchPath = (path: string, headers: Record<string, string> = {}) =>
				app.request(new URL(path, 'http://pluxum.test').href, { headers })

			const meta: MetaDto = await (await fetchPath('/api/forum/meta')).json()
			expect(meta.uiSlots).toContainEqual({ slot: 'thread.social', extId: OG_EXT_ID })

			const response = await fetchPath(threadCardPath(thread.ref))
			expect(response.status).toBe(200)
			expect(response.headers.get('content-type')).toBe('image/png')
			const png = new Uint8Array(await response.arrayBuffer())
			expect([...png.subarray(1, 4)].map((byte) => String.fromCharCode(byte)).join('')).toBe('PNG')
			expect(pngSize(png)).toEqual([1200, 630])

			const etag = response.headers.get('etag')
			expect(etag).toBeTruthy()
			expect(
				(await fetchPath(threadCardPath(thread.ref), { 'if-none-match': etag ?? '' })).status,
			).toBe(304)

			// What the card shows changed, so its ETag does too.
			;(await core.updateThread(admin, thread.id, { title: 'How, exactly?' })).unwrap()
			const renamed = await core.getThread(admin, thread.id)
			const again = await fetchPath(threadCardPath(renamed.unwrap().thread.ref))
			expect(again.status).toBe(200)
			expect(again.headers.get('etag')).not.toBe(etag)

			// The thread's card is kept until the cache is cleared; then it is drawn anew.
			const og = runtime.getService('og')
			expect(og?.clearCache()).toBe(1)
			expect(og?.clearCache()).toBe(0)
			const redrawn = await fetchPath(threadCardPath(renamed.unwrap().thread.ref))
			expect(redrawn.status).toBe(200)
			expect(og?.clearCache()).toBe(1)

			expect((await fetchPath(threadCardPath('99999'))).status).toBe(404)
			expect((await fetchPath(`/api/forum/ext/${OG_EXT_ID}/files/${thread.ref}`)).status).toBe(404)

			// Stopped, the card and the slot are gone.
			await runtime.stop('og')
			expect((await fetchPath(threadCardPath(thread.ref))).status).toBe(404)
			const after: MetaDto = await (await fetchPath('/api/forum/meta')).json()
			expect(after.uiSlots.some((slot) => slot.extId === OG_EXT_ID)).toBe(false)
		} finally {
			await runtime.close()
			await db.close()
		}
	})
})
