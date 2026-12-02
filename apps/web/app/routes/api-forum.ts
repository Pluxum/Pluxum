import type { Route } from './+types/api-forum'
import { invalidateForumCaches } from '../lib/forum-api.server'
import { forwardToHost } from '../lib/proxy.server'

export function loader({ request }: Route.LoaderArgs) {
	return forwardToHost(request)
}

// Writes that change nothing the cached `/meta`, categories or unread counts show.
const PRIVATE_WRITES = [
	'/api/forum/ext/forum-drafts/',
	'/api/forum/ext/forum-presence/',
	'/api/forum/ext/forum-trust/heartbeat',
	'/api/forum/ext/forum-digest/touch',
	'/api/forum/mcp',
]

export async function action({ request }: Route.ActionArgs) {
	const response = await forwardToHost(request)
	const { pathname } = new URL(request.url)
	if (!PRIVATE_WRITES.some((prefix) => pathname.startsWith(prefix))) invalidateForumCaches()
	return response
}
