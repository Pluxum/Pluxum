// The calls the slot components make to the messages plugin (`/api/forum/ext/forum-messages`):
// start a conversation and read or change who may message me. The inbox pages and the live
// connection stay in the host, which shares one poll between the rail, the drawer and the pages.

const BASE = '/api/forum/ext/forum-messages'

export type MessageAllow = 'everyone' | 'following' | 'nobody'

/** An API failure with the server's own (already translated) message when it sent one. */
export class MessagesError extends Error {
	constructor(
		readonly status: number,
		readonly body: unknown,
	) {
		super(`messages: ${status}`)
	}
}

async function request<T>(action: string, input?: Readonly<Record<string, unknown>>): Promise<T> {
	const init: RequestInit =
		input === undefined
			? { headers: { accept: 'application/json' } }
			: {
					method: 'POST',
					headers: { 'content-type': 'application/json', accept: 'application/json' },
					body: JSON.stringify(input),
				}
	const response = await fetch(`${BASE}/${action}`, init)
	const body: unknown = await response.json().catch(() => null)
	if (!response.ok) throw new MessagesError(response.status, body)
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- forum-api checks every ext answer against the plugin's output schema, which these types mirror.
	return body as T
}

export const messagesApi = {
	start: (userId: string) => request<{ id: string }>('start', { userId }),
	settings: () => request<{ allow: MessageAllow }>('settings'),
	setAllow: (allow: MessageAllow) => request<{ allow: MessageAllow }>('preference', { allow }),
}
