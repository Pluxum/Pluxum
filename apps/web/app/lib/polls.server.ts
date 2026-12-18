import { forumApi, textField } from './forum-api.server'
import { pollDraftOf, pollRequestOf, POLLS_EXT_ID } from '@pluxum/domain'

/**
 * Adds the poll a composer sent along (its hidden `poll` field) to the thread just posted. The
 * thread stands either way: when the poll is refused, its author can still add it from the opening
 * post's menu for a few minutes, so the refusal is only returned.
 */
export async function attachPoll(
	request: Request,
	form: FormData,
	threadId: string,
): Promise<string | null> {
	const draft = pollDraftOf(textField(form, 'poll'))
	if (draft === null) return null
	const result = await forumApi.extAction(request, POLLS_EXT_ID, 'create', {
		...pollRequestOf(draft, Date.now()),
		threadId,
	})
	return result.ok ? null : result.error.message
}
