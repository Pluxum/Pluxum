import { forumApi, textField } from './forum-api.server'

/** Enables anonymous treehole mode on the newly created thread when `anonymous === '1'`. */
export async function attachAnonymous(
	request: Request,
	form: FormData,
	threadId: string,
): Promise<void> {
	if (textField(form, 'anonymous') !== '1') return
	await forumApi.extAction(request, 'forum-anonymous', 'enable', { threadId })
}
