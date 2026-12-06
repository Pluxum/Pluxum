import { forumApi, textField } from './forum-api.server'

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null
}

/** Attaches an initial points bounty to the newly created thread if present in form data. */
export async function attachBounty(
	request: Request,
	form: FormData,
	threadId: string,
): Promise<string | null> {
	const raw = textField(form, 'bounty').trim()
	if (raw === '') return null
	let parsed: unknown
	try {
		parsed = JSON.parse(raw)
	} catch {
		return null
	}
	if (!isRecord(parsed) || typeof parsed.amount !== 'number') return null
	const days = typeof parsed.days === 'number' ? parsed.days : undefined
	const result = await forumApi.extAction(request, 'forum-bounty', 'create', {
		threadId,
		amount: parsed.amount,
		...(days !== undefined ? { days } : {}),
	})
	return result.ok ? null : result.error.message
}
