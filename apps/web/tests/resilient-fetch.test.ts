import { UNSAFE_decodeViaTurboStream as decode } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { DRAFT_FLUSH_EVENT } from '../app/lib/drafts'
import { createI18n } from '../app/lib/i18n'
import { resilientFetch, setFetchI18n } from '../app/lib/resilient-fetch'

setFetchI18n(createI18n())

afterEach(() => vi.unstubAllGlobals())

const post = () => new Request('https://forum.test/t/1.data', { method: 'POST', body: 'x' })

/** What React Router makes of an answer. */
async function read(response: Response): Promise<unknown> {
	expect(response.headers.has('X-Remix-Response')).toBe(true)
	if (response.body === null) throw new Error('no body')
	return (await decode(response.body, window)).value
}

describe('resilientFetch', () => {
	it('turns a write that did not arrive into a refusal the form can show, and saves drafts', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch')),
		)
		const flushed = vi.fn<() => void>()
		window.addEventListener(DRAFT_FLUSH_EVENT, flushed, { once: true })
		const response = await resilientFetch(post())
		expect(response.status).toBe(502)
		expect(await read(response)).toEqual({
			data: { ok: false, error: expect.stringContaining('网络异常') },
		})
		expect(flushed).toHaveBeenCalledOnce()
	})

	it("does the same for an answer that is not the router's own", async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>', { status: 413 })),
		)
		expect(await read(await resilientFetch(post()))).toEqual({
			data: { ok: false, error: expect.stringContaining('过大') },
		})
	})

	it('leaves reads, aborts and answers of actions alone while flushing drafts on action refusals', async () => {
		const refused = new Response('[]', { status: 400, headers: { 'X-Remix-Response': 'yes' } })
		vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(refused))
		const flushed = vi.fn<() => void>()
		window.addEventListener(DRAFT_FLUSH_EVENT, flushed, { once: true })
		expect(await resilientFetch(post())).toBe(refused)
		expect(flushed).toHaveBeenCalledOnce()
		vi.stubGlobal(
			'fetch',
			vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch')),
		)
		await expect(resilientFetch(new Request('https://forum.test/'))).rejects.toThrow(TypeError)
		vi.stubGlobal(
			'fetch',
			vi.fn<typeof fetch>().mockRejectedValue(new DOMException('', 'AbortError')),
		)
		await expect(resilientFetch(post())).rejects.toThrow(DOMException)
	})
})
