import type { ExtActionContribution, ExtFileContribution } from '@pluxum/sdk'
import type { StandardSchemaV1 } from '@standard-schema/spec'

export type {
	ExtActionContribution,
	ExtActionMethod,
	ExtFileContribution,
	ExtFileObject,
} from '@pluxum/sdk'

type AnyContribution = ExtActionContribution

/** A path segment of the ingress: lowercase words joined by dashes. */
const SEGMENT = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/

/**
 * Open registry behind the ext ingress. Registration is scoped to the contributor's generation:
 * the returned disposer withdraws exactly that registration, after which the path answers 404.
 */
export class ExtActionRegistry {
	private readonly entries = new Map<string, AnyContribution>()

	register<Input extends StandardSchemaV1, Output extends StandardSchemaV1>(
		contribution: ExtActionContribution<Input, Output>,
	): () => void {
		const { extId, action, method, handle } = contribution
		if (typeof extId !== 'string' || !SEGMENT.test(extId)) {
			throw new TypeError(`Invalid extension ID for an ext action: ${extId}`)
		}
		if (typeof action !== 'string' || !SEGMENT.test(action)) {
			throw new TypeError(`Invalid ext action name of "${extId}": ${action}`)
		}
		if (method !== 'GET' && method !== 'POST') {
			throw new TypeError(`Ext action "${extId}/${action}" declares an unknown method`)
		}
		if (typeof handle !== 'function') {
			throw new TypeError(`Ext action "${extId}/${action}" must provide a handler`)
		}
		const key = `${extId}/${action}`
		if (this.entries.has(key)) throw new Error(`Ext action "${key}" is already registered`)
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the registry stores contributions with their schema types erased; the ingress checks input and output against those same schemas at runtime before and after calling the handler.
		const stored = contribution as unknown as AnyContribution
		this.entries.set(key, stored)
		return () => {
			// A later registration under the same key belongs to someone else; leave it alone.
			if (this.entries.get(key) === stored) this.entries.delete(key)
		}
	}

	find(extId: string, action: string): AnyContribution | undefined {
		return this.entries.get(`${extId}/${action}`)
	}

	/** Whether this exact registration is still in place (it may be withdrawn while it runs). */
	holds(contribution: AnyContribution): boolean {
		return this.entries.get(`${contribution.extId}/${contribution.action}`) === contribution
	}

	keys(): string[] {
		return [...this.entries.keys()]
	}
}

/**
 * Open registry of binary file handlers for extensions. Registration is scoped to the
 * contributor's generation: the returned disposer withdraws that registration, after which
 * `GET /api/forum/ext/:extId/files/:fileId` answers 404.
 */
export class ExtFileRegistry {
	private readonly entries = new Map<string, ExtFileContribution>()

	register(contribution: ExtFileContribution): () => void {
		const { extId, read } = contribution
		if (typeof extId !== 'string' || !SEGMENT.test(extId)) {
			throw new TypeError(`Invalid extension ID for an ext file handler: ${extId}`)
		}
		if (typeof read !== 'function') {
			throw new TypeError(`Ext file handler "${extId}" must provide a read function`)
		}
		if (this.entries.has(extId)) {
			throw new Error(`Ext file handler "${extId}" is already registered`)
		}
		this.entries.set(extId, contribution)
		return () => {
			if (this.entries.get(extId) === contribution) this.entries.delete(extId)
		}
	}

	find(extId: string): ExtFileContribution | undefined {
		return this.entries.get(extId)
	}

	holds(contribution: ExtFileContribution): boolean {
		return this.entries.get(contribution.extId) === contribution
	}

	ids(): string[] {
		return [...this.entries.keys()]
	}
}
