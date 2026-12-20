import type { AuditActorInfo } from './admin-catalog'
import type { AdminAuditEntry } from './admin-p4'
import { forumApi } from './forum-api.server'

const MAX_RESOLVED_ACTORS = 30

/**
 * Resolves unique actor and user-target IDs found in audit entries into display names and handles
 * using the existing public profile lookup. Any missing/failed lookup is silently omitted so the
 * audit page always renders even when a referenced account was deleted.
 */
export async function resolveAuditActors(
	request: Request,
	entries: readonly AdminAuditEntry[],
): Promise<Record<string, AuditActorInfo>> {
	const ids = new Set<string>()
	for (const entry of entries) {
		if (entry.actorId && entry.actorId.trim() !== '') {
			ids.add(entry.actorId)
		}
		if (
			(entry.targetType === 'sudo' || entry.targetType === 'user') &&
			entry.targetId &&
			entry.targetId.trim() !== ''
		) {
			ids.add(entry.targetId)
		}
		if (ids.size >= MAX_RESOLVED_ACTORS) break
	}

	const uniqueIds = [...ids]
	if (uniqueIds.length === 0) return {}

	const results = await Promise.all(
		uniqueIds.map(async (id) => {
			try {
				const res = await forumApi.userProfile(request, id)
				if (!res.ok) return null
				const user = res.value.user
				return [
					id,
					{
						id: user.id,
						displayName: user.displayName,
						handle: user.handle,
					} satisfies AuditActorInfo,
				] as const
			} catch {
				return null
			}
		}),
	)

	const out: Record<string, AuditActorInfo> = {}
	for (const item of results) {
		if (item !== null) {
			out[item[0]] = item[1]
		}
	}
	return out
}
