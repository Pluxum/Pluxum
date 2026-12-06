import { forumApi, textField } from './forum-api.server'

/** Enables live mode on the newly created thread when `live === '1'` in the composer form. */
export async function attachLive(
	request: Request,
	form: FormData,
	threadId: string,
): Promise<string | null> {
	if (textField(form, 'live') !== '1') return null
	const result = await forumApi.extAction(request, 'forum-live', 'start', { threadId })
	return result.ok ? null : result.error.message
}
