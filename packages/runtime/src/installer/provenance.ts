import { z } from 'zod'
import { PluginInstallError } from './errors.ts'
import type { NpmAttestation, NpmPluginRelease } from './npm-registry.ts'
import type { PluginSigstoreInfo, PluginSourceRepository } from './review.ts'

const PROVENANCE_PREDICATE_PREFIX = 'https://slsa.dev/provenance/'
const VERIFY_TIMEOUT_MS = 15_000

/** The identity in the signing certificate, once sigstore has verified the bundle. */
export interface SigstoreIdentity {
	readonly issuer?: string
	readonly subject?: string
	readonly repository?: PluginSourceRepository
}

export type SigstoreVerify = (bundle: unknown) => Promise<SigstoreIdentity>

const BundleSchema = z.object({
	dsseEnvelope: z.object({ payload: z.string() }),
	verificationMaterial: z.object({
		tlogEntries: z
			.array(z.object({ logIndex: z.union([z.string(), z.number()]).optional() }))
			.optional(),
	}),
})

const StatementSchema = z.object({
	predicateType: z.string(),
	subject: z.array(z.object({ name: z.string(), digest: z.record(z.string(), z.string()) })),
})

/**
 * Certificate fields sigstore fills in from the CI job's token. The signed statement has the same
 * facts, but that one is written by the job itself.
 */
const REPOSITORY_URL_OID = '1.3.6.1.4.1.57264.1.12'
const REPOSITORY_ID_OID = '1.3.6.1.4.1.57264.1.15'
const REPOSITORY_OWNER_ID_OID = '1.3.6.1.4.1.57264.1.17'

interface CertificateField {
	readonly oid?: { readonly id: readonly number[] }
	readonly value: Uint8Array
}

/** Reads the source repository out of the extensions of a verified signing certificate. */
export function readSourceRepository(
	fields: readonly CertificateField[],
): PluginSourceRepository | undefined {
	const read = (oid: string): string | null => {
		const value = fields.find((field) => field.oid?.id.join('.') === oid)?.value
		const length = value?.[1]
		// Each is one DER UTF8String: a tag, the length in one or more bytes, the text.
		if (value === undefined || value[0] !== 0x0c || length === undefined) return null
		return Buffer.from(value.subarray(length < 0x80 ? 2 : 2 + (length & 0x7f))).toString('utf8')
	}
	const url = read(REPOSITORY_URL_OID)
	return url
		? { url, id: read(REPOSITORY_ID_OID), ownerId: read(REPOSITORY_OWNER_ID_OID) }
		: undefined
}

/** Verifies against the public sigstore instance; its trust root is cached in `tufCachePath`. */
export function createSigstoreVerify(options: { readonly tufCachePath: string }): SigstoreVerify {
	return async (bundle) => {
		const sigstore = await import('sigstore')
		try {
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- sigstore validates the bundle itself
			const signer = await sigstore.verify(bundle as Parameters<typeof sigstore.verify>[0], {
				tufCachePath: options.tufCachePath,
				timeout: VERIFY_TIMEOUT_MS,
			})
			return {
				issuer: signer.identity?.extensions?.issuer,
				subject: signer.identity?.subjectAlternativeName,
				repository: readSourceRepository(signer.identity?.oids ?? []),
			}
		} catch (error) {
			const refused =
				error instanceof sigstore.VerificationError ||
				error instanceof sigstore.PolicyError ||
				error instanceof sigstore.ValidationError
			throw new PluginInstallError(
				refused ? 'PROVENANCE_INVALID' : 'PROVENANCE_UNAVAILABLE',
				`${refused ? 'The provenance signature is not valid' : 'The provenance could not be checked'}: ${error instanceof Error ? error.message : String(error)}`,
				undefined,
				{ cause: error },
			)
		}
	}
}

/** The CI services npm publishes provenance from. Anyone can get a certificate from the others. */
const CI_ISSUERS = new Set(['https://token.actions.githubusercontent.com', 'https://gitlab.com'])

function packageUrl(release: NpmPluginRelease): string {
	return `pkg:npm/${release.name.replace('@', '%40')}@${release.version}`
}

function invalid(release: NpmPluginRelease, reason: string): PluginInstallError {
	return new PluginInstallError(
		'PROVENANCE_INVALID',
		`Provenance of "${release.name}@${release.version}" is not valid: ${reason}`,
		{ name: release.name, version: release.version },
	)
}

function parseJson(raw: string): unknown {
	try {
		return JSON.parse(raw)
	} catch {
		return undefined
	}
}

/**
 * Checks that a SLSA provenance attestation is signed by a CI identity and covers exactly the
 * tarball behind `release.integrity`. Throws when a published attestation does not hold up.
 */
export async function verifyNpmProvenance(
	release: NpmPluginRelease,
	attestations: readonly NpmAttestation[],
	verify: SigstoreVerify,
): Promise<PluginSigstoreInfo> {
	const attestation = attestations.find((item) =>
		item.predicateType.startsWith(PROVENANCE_PREDICATE_PREFIX),
	)
	if (!attestation) throw invalid(release, 'the registry lists no provenance attestation')
	const bundle = BundleSchema.safeParse(attestation.bundle)
	if (!bundle.success) throw invalid(release, 'the attestation bundle is malformed')

	const identity = await verify(attestation.bundle)
	// Without a certificate the bundle was signed with a bare key, which names no build.
	if (!identity.issuer || !identity.subject) {
		throw invalid(release, 'the signature carries no build identity')
	}
	if (!CI_ISSUERS.has(identity.issuer)) {
		throw invalid(release, `"${identity.issuer}" is not a CI service that signs provenance`)
	}

	const statement = StatementSchema.safeParse(
		parseJson(Buffer.from(bundle.data.dsseEnvelope.payload, 'base64').toString('utf8')),
	)
	if (!statement.success || statement.data.predicateType !== attestation.predicateType) {
		throw invalid(release, 'the signed statement is malformed')
	}
	const [algorithm, digest] = release.integrity.trim().split('-', 2)
	const expected = Buffer.from(digest ?? '', 'base64').toString('hex')
	const covered = statement.data.subject.some(
		(subject) =>
			subject.name === packageUrl(release) &&
			algorithm !== undefined &&
			subject.digest[algorithm] === expected,
	)
	if (!covered) throw invalid(release, 'the signed statement is about a different package')

	const logIndex = bundle.data.verificationMaterial.tlogEntries?.[0]?.logIndex
	return {
		verified: true,
		issuer: identity.issuer,
		subject: identity.subject,
		repository: identity.repository,
		transparencyLogUrl:
			logIndex === undefined ? undefined : `https://search.sigstore.dev/?logIndex=${logIndex}`,
	}
}
