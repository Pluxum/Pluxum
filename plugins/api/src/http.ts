// Shared pieces of every forum route: the error shape, core results and input validation.
import { sValidator } from '@hono/standard-validator'
import type { ForumResult } from '@pluxum/core'
import {
	failure as keyed,
	type ApiError,
	type ForumError,
	type ForumErrorCode,
} from '@pluxum/domain'
import type { StandardSchemaV1 } from '@standard-schema/spec'

export const STATUS: Readonly<Record<ForumErrorCode, number>> = {
	invalid: 422,
	unauthenticated: 401,
	forbidden: 403,
	not_found: 404,
	conflict: 409,
	unavailable: 503,
	rate_limited: 429,
}

export function errorResponse(status: number, error: ApiError): Response {
	return Response.json({ error }, { status })
}

/** Carries an expected failure from a handler to the shared error response. */
export class ApiFailure extends Error {
	constructor(
		readonly status: number,
		readonly failure: ApiError,
	) {
		super(failure.message)
	}
}

export const forumFailure = (failure: ForumError) => new ApiFailure(STATUS[failure.code], failure)
/** The value of a core result; a failure becomes the error response every forum route shares. */
export function valueOf<T>(result: ForumResult<T>): T {
	if (result.isErr()) throw forumFailure(result.error)
	return result.value
}

export function noContent(result: ForumResult<void>): Response {
	valueOf(result)
	return new Response(null, { status: 204 })
}

export const validateJson = <S extends StandardSchemaV1>(targetSchema: S) =>
	sValidator('json', targetSchema, (result) => {
		if (!result.success) return errorResponse(422, keyed('invalid', 'request.invalid'))
		return undefined
	})

export const validateQuery = <S extends StandardSchemaV1>(targetSchema: S) =>
	sValidator('query', targetSchema, (result) => {
		if (!result.success) return errorResponse(422, keyed('invalid', 'request.invalid'))
		return undefined
	})
