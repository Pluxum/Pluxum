import { isUnread, READS_EXT_ID, type ThreadDto } from '@pluxum/domain'
import { useEffect, useState } from 'react'

import { usePostHotkey } from '@pluxum/sdk/web'
import { postExtJson } from '@pluxum/ui'

function markRead(threadId: string, signal?: AbortSignal): Promise<boolean> {
	return postExtJson(READS_EXT_ID, 'mark', { threadId }, { signal }).then(
		() => true,
		() => {
			// Best effort: the thread simply stays unread until the next view.
			return false
		},
	)
}

/**
 * `thread.view`: draws nothing. Once the last page of an unread thread is on screen it tells the
 * reads extension the viewer has read it; M does the same from any page of it. A plain request
 * rather than a route action, so the page does not reload for a bookkeeping call; the lists catch
 * up the next time they load.
 */
export function MarkThreadRead({ thread, atEnd }: { thread: ThreadDto; atEnd: boolean }) {
	const unread = isUnread(thread)
	const threadId = thread.id
	const [markedFor, setMarkedFor] = useState<string | null>(null)
	const marked = markedFor === threadId
	useEffect(() => {
		const controller = new AbortController()
		if (atEnd && unread && !marked) void markRead(threadId, controller.signal)
		return () => controller.abort()
	}, [atEnd, unread, marked, threadId])
	usePostHotkey(
		'thread.markRead',
		() => {
			void markRead(threadId).then((ok) => {
				if (ok) setMarkedFor(threadId)
			})
		},
		{ enabled: unread && !marked },
	)
	return null
}
