// The calls the slot components and the inbox pages make to the messages plugin
// (`/api/forum/ext/forum-messages`). The live connection stays in the host, which shares one poll
// between the rail, the drawer and the pages (`useMessagesVersion` and friends).
import {
	MESSAGES_EXT_ID,
	type ConversationDetail,
	type ConversationDto,
	type ConversationList,
	type MessageAllow,
	type MessageDto,
} from './types.ts'

const BASE = `/api/forum/ext/${MESSAGES_EXT_ID}`

export type { MessageAllow }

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
	list: () => request<ConversationList>('list'),
	get: (id: string, before?: number) =>
		request<ConversationDetail>(
			`get?id=${encodeURIComponent(id)}${before === undefined ? '' : `&before=${before}`}`,
		),
	start: (userId: string) => request<{ id: string }>('start', { userId }),
	group: (title: string, memberIds: readonly string[]) =>
		request<{ id: string }>('group', { title, memberIds }),
	send: (conversationId: string, body: string) =>
		request<MessageDto>('send', { conversationId, body }),
	read: (conversationId: string, seq: number) =>
		request<{ unread: number }>('read', { conversationId, seq }),
	leave: (conversationId: string) => request<{ left: boolean }>('leave', { conversationId }),
	members: (conversationId: string, change: { add?: string[]; remove?: string[] }) =>
		request<ConversationDto>('members', { conversationId, ...change }),
	rename: (conversationId: string, title: string) =>
		request<ConversationDto>('rename', { conversationId, title }),
	settings: () => request<{ allow: MessageAllow }>('settings'),
	setAllow: (allow: MessageAllow) => request<{ allow: MessageAllow }>('preference', { allow }),
	block: (userId: string, on: boolean) => request<{ blocked: boolean }>('block', { userId, on }),
	blocks: () =>
		request<{ items: Array<{ id: string; handle: string; displayName: string }> }>('blocks'),
	blockState: (userId: string) =>
		request<{ blocked: boolean }>(`block-state?userId=${encodeURIComponent(userId)}`),
}
