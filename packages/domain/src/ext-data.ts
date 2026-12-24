import { isEntityId, isRecord } from './content.ts'
import type { MetaDto, ThreadDto, UserDto } from './dto.ts'

// Readers of what extensions attach to DTOs (`ext[<extension ID>]`), for the host's own displays
// (an unread dot in a thread list, a member's avatar) and the plugin that owns the data alike.
// The data crosses the API untyped, so each reader checks its shape.

export const READS_EXT_ID = 'forum-reads'

/** The moment the viewer has read the thread up to, or undefined when the extension says nothing. */
export function readThroughOf(thread: Pick<ThreadDto, 'ext'>): string | undefined {
	const value = thread.ext[READS_EXT_ID]
	if (typeof value !== 'object' || value === null || !('readThrough' in value)) return undefined
	return typeof value.readThrough === 'string' ? value.readThrough : undefined
}

/** Whether the thread has activity the viewer has not read. Without the extension nothing is unread. */
export function isUnread(thread: Pick<ThreadDto, 'ext' | 'lastPostAt'>): boolean {
	const readThrough = readThroughOf(thread)
	return readThrough !== undefined && thread.lastPostAt > readThrough
}

const ATTACHMENTS_EXT_ID = 'forum-attachments'

/** The picture a user uploaded, while forum-attachments runs; undefined means the default one. */
export function avatarUrlOf(user: UserDto): string | undefined {
	const data = user.ext?.[ATTACHMENTS_EXT_ID]
	if (!isRecord(data) || typeof data.avatarUrl !== 'string') return undefined
	return data.avatarUrl.startsWith(`/api/forum/ext/${ATTACHMENTS_EXT_ID}/files/`)
		? data.avatarUrl
		: undefined
}

/**
 * The picture drawn for an account when it was created. Undefined for a stand-in without an ID,
 * which is shown by its initial.
 */
export function defaultAvatarUrlOf(user: Pick<UserDto, 'id'>): string | undefined {
	return isEntityId(user.id) ? `/api/forum/avatars/${user.id}.png` : undefined
}

/** Whether Pluxum Accounts marks the signed-in member as still having to confirm their address. */
export function isUnverified(meta: Pick<MetaDto, 'viewer'> | null): boolean {
	const data = meta?.viewer.user?.ext?.['forum-accounts']
	return isRecord(data) && data.unverified === true
}
