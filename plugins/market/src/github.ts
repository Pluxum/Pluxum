import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from 'jose'
import { z } from 'zod'

const ISSUER = 'https://token.actions.githubusercontent.com'

/** The repository a GitHub Actions job runs for, as GitHub itself signed it. */
export interface CallingRepository {
	readonly name: string
	readonly id: string
	readonly ownerId: string
}

const Claims = z.object({
	repository: z.string(),
	repository_id: z.string(),
	repository_owner_id: z.string(),
})

export const githubKeys = (): JWTVerifyGetKey =>
	createRemoteJWKSet(new URL(`${ISSUER}/.well-known/jwks`))

/**
 * Reads the identity token of a GitHub Actions job made for `audience`; `null` when it is not one,
 * was made for another site or has expired. Rejects when GitHub's keys cannot be fetched.
 */
export async function readActionsToken(
	token: string,
	audience: string,
	keys: JWTVerifyGetKey,
): Promise<CallingRepository | null> {
	try {
		const { payload } = await jwtVerify(token, keys, {
			issuer: ISSUER,
			audience,
			algorithms: ['RS256'],
			requiredClaims: ['exp'],
		})
		const claims = Claims.safeParse(payload)
		if (!claims.success) return null
		const { repository, repository_id: id, repository_owner_id: ownerId } = claims.data
		return { name: repository, id, ownerId }
	} catch (error) {
		// Bad tokens have their own classes; the base class and fetch errors mean no keys.
		if (
			error instanceof errors.JWTInvalid ||
			error instanceof errors.JWTExpired ||
			error instanceof errors.JWTClaimValidationFailed ||
			error instanceof errors.JWSInvalid ||
			error instanceof errors.JWSSignatureVerificationFailed ||
			error instanceof errors.JOSEAlgNotAllowed ||
			error instanceof errors.JWKSNoMatchingKey
		) {
			return null
		}
		throw error
	}
}
