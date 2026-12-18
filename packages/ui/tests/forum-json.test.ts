import { setupI18n } from '@lingui/core'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { apiErrorTextOfBody, getForumJson, postExtJson, postForumJson } from '../src/index'

const i18n = setupI18n({ locale: 'zh-CN', messages: { 'zh-CN': {} } })

function respond(body: unknown, status = 200) {
	const fetchMock = vi.fn<() => Promise<Response>>(() =>
		Promise.resolve(Response.json(body, { status })),
	)
	vi.stubGlobal('fetch', fetchMock)
	return fetchMock
}

afterEach(() => vi.unstubAllGlobals())

describe('forum API requests', () => {
	it('reads JSON below /api/forum and throws on a failed request', async () => {
		const fetchMock = respond({ items: [] })
		expect(await getForumJson('/meta')).toEqual({ items: [] })
		expect(fetchMock).toHaveBeenCalledWith(
			'/api/forum/meta',
			expect.objectContaining({ headers: { accept: 'application/json' } }),
		)
		respond({}, 503)
		await expect(getForumJson('/meta')).rejects.toThrow('503 /meta')
	})

	it('posts a plugin action and words a failure in the visitor language', async () => {
		const fetchMock = respond({ ok: true })
		expect(await postExtJson('forum-x', 'do', { a: 1 })).toEqual({ ok: true })
		expect(fetchMock).toHaveBeenCalledWith(
			'/api/forum/ext/forum-x/do',
			expect.objectContaining({ method: 'POST', body: '{"a":1}' }),
		)
		respond({ error: { key: 'auth.required', message: 'login' } }, 401)
		await expect(postForumJson('/x', {}, { i18n })).rejects.toThrow('请先登录')
		respond({ error: { key: 'future.key', message: 'fallback text' } }, 400)
		await expect(postForumJson('/x', {}, { i18n })).rejects.toThrow('fallback text')
		respond({}, 500)
		await expect(postForumJson('/x')).rejects.toThrow('500 /x')
	})

	it('words an API error body, and ignores other bodies', () => {
		expect(apiErrorTextOfBody(i18n, { error: { key: 'permission.denied', message: 'x' } })).toBe(
			'没有权限',
		)
		expect(apiErrorTextOfBody(i18n, { nope: true })).toBeNull()
	})
})
