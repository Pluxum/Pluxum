import type { UserRemoval, UserRemovalContribution } from '@pluxum/sdk'
import { CONTRIBUTION_ID } from './policies.ts'

/** Subject of the Ghost account: no login method issues it, so nobody signs in as Ghost. */
export const GHOST_SUBJECT = 'forum:ghost'
/** Ghost's handle when it is free (`/u/ghost`); new accounts cannot take it. */
export const GHOST_HANDLE = 'ghost'
export const GHOST_DISPLAY_NAME = 'Ghost'

const REMOVAL_ATTEMPTS = 3

/** Open registry of user removal handlers, scoped like the other registries to a generation. */
export class UserRemovalRegistry {
	private readonly entries = new Map<string, UserRemovalContribution>()

	register(contribution: UserRemovalContribution): () => void {
		const { id, remove } = contribution
		if (typeof id !== 'string' || !CONTRIBUTION_ID.test(id)) {
			throw new TypeError(`Invalid user removal ID: ${id}`)
		}
		if (typeof remove !== 'function') {
			throw new TypeError(`User removal "${id}" must provide a remove function`)
		}
		if (this.entries.has(id)) throw new Error(`User removal "${id}" is already registered`)
		this.entries.set(id, contribution)
		return () => {
			if (this.entries.get(id) === contribution) this.entries.delete(id)
		}
	}

	/**
	 * Runs every handler one after another. The account is gone by then and nothing comes back to
	 * this later, so a failing one is tried again before it is reported; the rest still run.
	 */
	async run(
		removal: UserRemoval,
		onFailure: (error: unknown, contributionId: string) => void,
	): Promise<void> {
		for (const entry of this.entries.values()) {
			for (let attempt = 1; ; attempt++) {
				try {
					// oxlint-disable-next-line no-await-in-loop -- handlers run one at a time on purpose.
					await entry.remove(removal)
					break
				} catch (error) {
					if (attempt >= REMOVAL_ATTEMPTS) {
						onFailure(error, entry.id)
						break
					}
					// oxlint-disable-next-line no-await-in-loop -- waiting is the point.
					await new Promise((resolve) => setTimeout(resolve, 200 * attempt))
				}
			}
		}
	}
}
