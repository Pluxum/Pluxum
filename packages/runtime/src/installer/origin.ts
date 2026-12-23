import type { PluginInstallReview, PluginSourceRepository } from './review.ts'

/** Where a release came from, kept with each installed version so that an upgrade can compare. */
export interface PluginOrigin {
	/** npm account that published it. */
	readonly publisher: string | null
	/** The repository whose CI built it, from the verified provenance. */
	readonly repository: PluginSourceRepository | null
}

export interface PluginOriginChange {
	readonly kind: 'provenance-lost' | 'repository-changed' | 'publisher-changed'
	readonly previous: string
	readonly current: string | null
}

export function originOf(review: PluginInstallReview): PluginOrigin {
	return {
		publisher: review.publisher ?? null,
		repository: review.sigstore?.verified ? (review.sigstore.repository ?? null) : null,
	}
}

function sameRepository(a: PluginSourceRepository, b: PluginSourceRepository): boolean {
	if (a.id === null || b.id === null) return a.url === b.url
	// A repository that moved to another owner is no longer in the same hands.
	return a.id === b.id && a.ownerId === b.ownerId
}

/**
 * What an admin should look at before taking an upgrade: signs that someone else made it. Built by
 * the same repository, it is fine whichever account published it.
 */
export function compareOrigins(
	previous: PluginOrigin | null,
	current: PluginOrigin,
): readonly PluginOriginChange[] {
	if (previous === null) return []
	const changes: PluginOriginChange[] = []
	if (previous.repository) {
		if (current.repository && sameRepository(previous.repository, current.repository)) return []
		changes.push(
			current.repository
				? {
						kind: 'repository-changed',
						previous: previous.repository.url,
						current: current.repository.url,
					}
				: { kind: 'provenance-lost', previous: previous.repository.url, current: null },
		)
	}
	if (previous.publisher !== null && previous.publisher !== current.publisher) {
		changes.push({
			kind: 'publisher-changed',
			previous: previous.publisher,
			current: current.publisher,
		})
	}
	return changes
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const textOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null)

/** Reads what the database holds; versions installed before origins were kept have none. */
export function parseOrigin(value: unknown): PluginOrigin | null {
	if (!isRecord(value)) return null
	const { repository } = value
	return {
		publisher: textOrNull(value.publisher),
		repository:
			isRecord(repository) && typeof repository.url === 'string'
				? {
						url: repository.url,
						id: textOrNull(repository.id),
						ownerId: textOrNull(repository.ownerId),
					}
				: null,
	}
}
