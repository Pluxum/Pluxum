import { forumApi, textField } from './forum-api.server'

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null
}

/** Attaches an initial points bounty to the newly created thread if present in form data. */
export async function attachBounty(
	request: Request,
	form: FormData,
	threadId: string,
): Promise<void> {
	const raw = textField(form, 'bounty').trim()
	if (raw === '') return
	let parsed: unknown
	try {
		parsed = JSON.parse(raw)
	} catch {
		return
	}
	if (!isRecord(parsed) || typeof parsed.amount !== 'number') return
	const days = typeof parsed.days === 'number' ? parsed.days : undefined
	await forumApi.extAction(request, 'forum-bounty', 'create', {
		threadId,
		amount: parsed.amount,
		...(days !== undefined ? { days } : {}),
	})
}
