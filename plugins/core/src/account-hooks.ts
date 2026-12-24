import type { ForumError } from '@pluxum/domain'
import { EXTENSION_TIMEOUT_MS, TIMED_OUT, withTimeout } from './extensions.ts'
import { CONTRIBUTION_ID } from './policies.ts'

/** Tells whose bot an account is, so that what holds the owner back holds the bot back too. */
export type AccountOwnerContribution = Readonly<{
	id: string
	/** The owner's user ID, or null for an account nobody runs. Asked for every request: keep it in memory. */
	ownerOf: (userId: string) => string | null
}>

/** Decides whether an account may open a session at all (a banned one may not). */
export type SignInGuardContribution = Readonly<{
	id: string
	refuse: (userId: string) => ForumError | null | Promise<ForumError | null>
}>

export type SignOutReason = 'everywhere' | 'password' | 'ban' | 'removal'

/** Cleans up what outlives sessions (push subscriptions, access tokens) once all of them ended. */
export type SignOutContribution = Readonly<{
	id: string
	signedOut: (event: Readonly<{ userId: string; reason: SignOutReason }>) => void | Promise<void>
}>

class Contributions<T extends Readonly<{ id: string }>> {
	private readonly entries = new Map<string, T>()

	constructor(private readonly what: string) {}

	register(contribution: T): () => void {
		const { id } = contribution
		if (!CONTRIBUTION_ID.test(id)) throw new TypeError(`Invalid ${this.what} ID: ${id}`)
		if (this.entries.has(id)) throw new Error(`${this.what} "${id}" is already registered`)
		this.entries.set(id, contribution)
		return () => {
			if (this.entries.get(id) === contribution) this.entries.delete(id)
		}
	}

	list(): T[] {
		return [...this.entries.values()]
	}
}

type OnFailure = (error: unknown, contributionId: string) => void

async function answered<T>(work: () => T | Promise<T>): Promise<T> {
	const outcome = await withTimeout(Promise.resolve().then(work), EXTENSION_TIMEOUT_MS)
	if (outcome === TIMED_OUT) throw new Error(`No answer within ${EXTENSION_TIMEOUT_MS} ms`)
	return outcome
}

export class AccountHooks {
	readonly owners = new Contributions<AccountOwnerContribution>('account owner source')
	readonly signIn = new Contributions<SignInGuardContribution>('sign-in guard')
	readonly signOut = new Contributions<SignOutContribution>('sign-out handler')

	ownerOf(userId: string): string | null {
		for (const { ownerOf } of this.owners.list()) {
			const owner = ownerOf(userId)
			if (owner !== null) return owner
		}
		return null
	}

	/** The first refusal, or null. A guard that fails is skipped: it must not lock everyone out. */
	async refusal(userId: string, onFailure: OnFailure): Promise<ForumError | null> {
		const verdicts = await Promise.all(
			this.signIn.list().map(async (guard) => {
				try {
					return await answered(() => guard.refuse(userId))
				} catch (error) {
					onFailure(error, guard.id)
					return null
				}
			}),
		)
		return verdicts.find((verdict) => verdict !== null) ?? null
	}

	async signedOut(userId: string, reason: SignOutReason, onFailure: OnFailure): Promise<void> {
		await Promise.all(
			this.signOut.list().map(async (handler) => {
				try {
					await answered(() => handler.signedOut({ userId, reason }))
				} catch (error) {
					onFailure(error, handler.id)
				}
			}),
		)
	}
}
