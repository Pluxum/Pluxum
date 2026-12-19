// The shapes the messages plugin's API answers, as the inbox pages read them (the schemas are
// the backend's, in `src/index.ts`).
import type { MessagesLiveMessage } from '@pluxum/sdk/web'

export const MESSAGES_EXT_ID = 'forum-messages'
export const MESSAGE_BODY_MAX = 2000

export type MessageUser = Readonly<{ id: string; handle: string; displayName: string }>

export type MessageDto = MessagesLiveMessage

export type ConversationDto = Readonly<{
	id: string
	kind: 'direct' | 'group'
	title: string
	ownerId: string
	members: MessageUser[]
	lastMessage: MessageDto | null
	unread: number
	updatedAt: string
}>

export type ConversationList = Readonly<{ items: ConversationDto[]; unread: number }>
export type ConversationDetail = Readonly<{
	conversation: ConversationDto
	messages: MessageDto[]
	hasMore: boolean
}>
export type MessageAllow = 'everyone' | 'following' | 'nobody'

/** How a conversation is named: a group's title, else the other people's names. */
export function conversationName(
	conversation: ConversationDto,
	viewerId: string | undefined,
): string {
	if (conversation.title !== '') return conversation.title
	const others = conversation.members.filter((member) => member.id !== viewerId)
	return (others.length > 0 ? others : conversation.members)
		.map((member) => member.displayName)
		.join('、')
}

/** The other person of a direct conversation. */
export function otherMember(
	conversation: ConversationDto,
	viewerId: string | undefined,
): MessageUser | undefined {
	return conversation.members.find((member) => member.id !== viewerId) ?? conversation.members[0]
}
