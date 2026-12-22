import type { ForumError, ThreadKind } from '@pluxum/domain'
import type {
	PostAdmitEvent,
	PostAdmitRejection,
	PostAfterWriteEvent,
	PostBeforeWriteEvent,
	PostHookContribution,
	PostHookRejection,
	PostHookRejectionCode,
} from '@pluxum/sdk'
import { EXTENSION_TIMEOUT_MS, TIMED_OUT, withTimeout } from './extensions.ts'
import { CONTRIBUTION_ID } from './policies.ts'

/**
 * Who a new reply answers, and so who hears about it: inside a floor, the author of the reply it
 * answered or else the floor's author; otherwise the thread's author.
 */
export function answeredAuthorOf(
	event: Extract<PostAfterWriteEvent, Readonly<{ kind: 'post.created' }>>,
): string {
	return event.replyToAuthorId ?? event.parentAuthorId ?? event.threadAuthorId
}

/** How a notice names the place of a post: `《title》` for a topic, `动态` for a note. */
export function threadPlace(kind: ThreadKind, title: string): string {
	return kind === 'note' ? '动态' : `《${title}》`
}

function isRejectionCode(value: unknown): value is PostHookRejectionCode {
	return value === 'invalid' || value === 'forbidden'
}

function isRejection(
	value: unknown,
	codes: (code: unknown) => boolean,
): value is PostAdmitRejection {
	return (
		typeof value === 'object' &&
		value !== null &&
		'message' in value &&
		typeof value.message === 'string' &&
		value.message.trim() !== '' &&
		(!('code' in value) || value.code === undefined || codes(value.code))
	)
}

/**
 * Open registry of post hooks. Registration is scoped to the contributor's generation: the
 * returned disposer withdraws exactly that registration and is safe to call more than once.
 */
export class PostHookRegistry {
	private readonly entries = new Map<string, PostHookContribution>()

	register(contribution: PostHookContribution): () => void {
		const { id, admit, beforeWrite, afterWrite } = contribution
		if (typeof id !== 'string' || !CONTRIBUTION_ID.test(id)) {
			throw new TypeError(`Invalid post hook ID: ${id}`)
		}
		if (admit !== undefined && typeof admit !== 'function') {
			throw new TypeError(`Post hook "${id}" admit must be a function`)
		}
		if (beforeWrite !== undefined && typeof beforeWrite !== 'function') {
			throw new TypeError(`Post hook "${id}" beforeWrite must be a function`)
		}
		if (afterWrite !== undefined && typeof afterWrite !== 'function') {
			throw new TypeError(`Post hook "${id}" afterWrite must be a function`)
		}
		if (admit === undefined && beforeWrite === undefined && afterWrite === undefined) {
			throw new TypeError(`Post hook "${id}" must provide admit, beforeWrite or afterWrite`)
		}
		if (this.entries.has(id)) {
			throw new Error(`Post hook "${id}" is already registered`)
		}
		this.entries.set(id, contribution)
		return () => {
			if (this.entries.get(id) === contribution) this.entries.delete(id)
		}
	}

	ids(): string[] {
		return [...this.entries.keys()]
	}

	/**
	 * Runs every registered `admit` hook in parallel and returns the first refusal in registration
	 * order, or null. A hook that throws, answers with something that is not a refusal or takes longer than
	 * `EXTENSION_TIMEOUT_MS` is reported via `onFailure` and skipped.
	 */
	async admit(
		event: PostAdmitEvent,
		onFailure: (error: unknown, hookId: string) => void,
	): Promise<ForumError | null> {
		const hooks = [...this.entries.values()]
		const verdicts = await Promise.all(
			hooks.map(async (entry): Promise<ForumError | null> => {
				const { admit } = entry
				if (!admit) return null
				try {
					const verdict = await withTimeout(
						Promise.resolve().then(() => admit(event)),
						EXTENSION_TIMEOUT_MS,
					)
					if (verdict === TIMED_OUT) throw new Error(`No answer within ${EXTENSION_TIMEOUT_MS} ms`)
					if (verdict === undefined) return null
					if (!isRejection(verdict, (code) => isRejectionCode(code) || code === 'rate_limited')) {
						throw new TypeError('The hook returned an invalid rejection')
					}
					// Withdrawn while answering: its verdict no longer counts.
					if (this.entries.get(entry.id) !== entry) return null
					return rejected(verdict)
				} catch (error) {
					onFailure(error, entry.id)
					return null
				}
			}),
		)
		return verdicts.find((verdict) => verdict !== null) ?? null
	}

	/**
	 * Runs every registered `beforeWrite` hook in registration order. Returns the first rejection,
	 * or null when all hooks let the write through. A hook that throws is reported via `onFailure`
	 * and skipped so a broken extension does not block forum writes.
	 */
	beforeWrite(
		event: PostBeforeWriteEvent,
		onFailure: (error: unknown, hookId: string) => void,
	): ForumError | null {
		for (const entry of this.entries.values()) {
			if (!entry.beforeWrite) continue
			try {
				const verdict = entry.beforeWrite(event)
				if (verdict === undefined) continue
				if (
					typeof verdict !== 'object' ||
					verdict === null ||
					typeof verdict.message !== 'string' ||
					!verdict.message.trim() ||
					(verdict.code !== undefined && !isRejectionCode(verdict.code))
				) {
					throw new TypeError('The hook returned an invalid rejection')
				}
				return rejected(verdict)
			} catch (error) {
				onFailure(error, entry.id)
			}
		}
		return null
	}

	/**
	 * Delivers a committed write event to every registered `afterWrite` hook in parallel. One that
	 * throws or takes too long is reported through `onFailure`; the write itself has already
	 * succeeded.
	 */
	async afterWrite(
		event: PostAfterWriteEvent,
		onFailure: (error: unknown, hookId: string) => void,
	): Promise<void> {
		const hooks = [...this.entries.values()].filter(
			(
				entry,
			): entry is PostHookContribution & {
				afterWrite: NonNullable<PostHookContribution['afterWrite']>
			} => typeof entry.afterWrite === 'function',
		)
		if (hooks.length === 0) return
		await Promise.all(
			hooks.map(async (entry) => {
				try {
					const outcome = await withTimeout(
						Promise.resolve().then(() => entry.afterWrite(event)),
						EXTENSION_TIMEOUT_MS,
					)
					if (outcome === TIMED_OUT) throw new Error(`No answer within ${EXTENSION_TIMEOUT_MS} ms`)
				} catch (error) {
					onFailure(error, entry.id)
				}
			}),
		)
	}
}

/** A hook's refusal as the error a write fails with. */
function rejected(verdict: PostAdmitRejection | PostHookRejection): ForumError {
	const { message, key, params } = verdict
	return {
		code: verdict.code ?? 'invalid',
		message,
		...(key === undefined ? {} : { key }),
		...(params === undefined ? {} : { params }),
	}
}
