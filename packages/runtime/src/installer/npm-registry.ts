import semver from 'semver'
import { z } from 'zod'
import { PluginInstallError } from './errors.ts'

export const DEFAULT_NPM_REGISTRY = 'https://registry.npmjs.org/'

const MAX_METADATA_BYTES = 16 * 1024 * 1024
const REQUEST_TIMEOUT_MS = 30_000

const PACKAGE_NAME_RE = /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/
const DIST_TAG_RE = /^[A-Za-z][A-Za-z0-9._-]*$/

const VersionSchema = z.object({
	name: z.string(),
	version: z.string(),
	deprecated: z.union([z.string(), z.boolean()]).optional(),
	_npmUser: z.object({ name: z.string() }).optional(),
	dist: z.object({
		tarball: z.string(),
		integrity: z.string().optional(),
		attestations: z.object({ provenance: z.unknown().optional() }).optional(),
	}),
})

const PackumentSchema = z.object({
	name: z.string(),
	'dist-tags': z.record(z.string(), z.string()).default({}),
	versions: z.record(z.string(), z.unknown()).default({}),
	time: z.record(z.string(), z.unknown()).default({}),
})

const AttestationsSchema = z.object({
	attestations: z.array(z.object({ predicateType: z.string(), bundle: z.unknown() })),
})

export interface NpmPluginRelease {
	readonly name: string
	readonly version: string
	readonly tarballUrl: string
	readonly integrity: string
	/** `null` when the registry does not say; the cooldown check then treats it as too new. */
	readonly publishedAt: string | null
	readonly publisher: string | undefined
	readonly deprecated: string | undefined
	readonly hasProvenance: boolean
}

export interface NpmAttestation {
	readonly predicateType: string
	readonly bundle: unknown
}

export interface NpmRegistryClient {
	resolve(name: string, versionOrTag?: string): Promise<NpmPluginRelease>
	download(release: NpmPluginRelease, maxBytes: number): Promise<Uint8Array>
	attestations(release: NpmPluginRelease): Promise<readonly NpmAttestation[]>
}

function statusOf(error: unknown): number | undefined {
	const status: unknown =
		typeof error === 'object' && error !== null ? Reflect.get(error, 'statusCode') : undefined
	return typeof status === 'number' ? status : undefined
}

function parseRegistryUrl(raw: string): URL {
	const url = new URL(raw)
	if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) {
		throw new TypeError('The npm registry must be an http(s) URL without credentials')
	}
	if (!url.pathname.endsWith('/')) url.pathname += '/'
	return url
}

function parseResponse<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
	const parsed = schema.safeParse(value)
	if (!parsed.success) {
		throw new PluginInstallError(
			'REGISTRY_UNAVAILABLE',
			`The npm registry returned an unexpected ${what}: ${z.prettifyError(parsed.error)}`,
		)
	}
	return parsed.data
}

function pickVersion(packument: z.infer<typeof PackumentSchema>, wanted: string): string {
	const version = Object.hasOwn(packument.versions, wanted)
		? wanted
		: Object.hasOwn(packument['dist-tags'], wanted)
			? packument['dist-tags'][wanted]
			: undefined
	if (version === undefined || !Object.hasOwn(packument.versions, version)) {
		throw new PluginInstallError(
			'PACKAGE_NOT_FOUND',
			`npm package "${packument.name}" has no version or tag "${wanted}"`,
			{ name: packument.name, version: wanted },
		)
	}
	return version
}

/** Reads npm packages over the registry API. It never runs `npm` and never executes package code. */
export function createNpmRegistryClient(
	options: { readonly registry?: string } = {},
): NpmRegistryClient {
	const registry = parseRegistryUrl(options.registry ?? DEFAULT_NPM_REGISTRY)

	async function get(
		target: string,
		maxBytes: number,
		what: string,
		tooLarge: 'ARCHIVE_TOO_LARGE' | 'REGISTRY_UNAVAILABLE',
	): Promise<Buffer> {
		const { default: registryFetch } = await import('npm-registry-fetch')
		const chunks: Buffer[] = []
		let bytes = 0
		try {
			const response = await registryFetch(target, {
				registry: registry.href,
				timeout: REQUEST_TIMEOUT_MS,
				fetchRetries: 1,
				fetchRetryFactor: 2,
				fetchRetryMintimeout: 500,
				fetchRetryMaxtimeout: 2_000,
				userAgent: 'pluxum-plugin-installer',
			})
			for await (const chunk of response.body) {
				const data = Buffer.from(chunk)
				bytes += data.byteLength
				if (bytes > maxBytes) {
					throw new PluginInstallError(tooLarge, `The ${what} is larger than ${maxBytes} bytes`, {
						maxBytes,
					})
				}
				chunks.push(data)
			}
		} catch (error) {
			if (error instanceof PluginInstallError) throw error
			if (statusOf(error) === 404) {
				throw new PluginInstallError(
					'PACKAGE_NOT_FOUND',
					`The npm registry has no such ${what}`,
					undefined,
					{ cause: error },
				)
			}
			throw new PluginInstallError(
				'REGISTRY_UNAVAILABLE',
				`Could not read the ${what} from the npm registry: ${error instanceof Error ? error.message : String(error)}`,
				undefined,
				{ cause: error },
			)
		}
		return Buffer.concat(chunks)
	}

	async function getJson(target: string, what: string): Promise<unknown> {
		const body = await get(target, MAX_METADATA_BYTES, what, 'REGISTRY_UNAVAILABLE')
		try {
			return JSON.parse(body.toString('utf8'))
		} catch (error) {
			throw new PluginInstallError(
				'REGISTRY_UNAVAILABLE',
				`The npm registry returned an invalid ${what}`,
				undefined,
				{ cause: error },
			)
		}
	}

	return {
		async resolve(name, versionOrTag = 'latest') {
			if (name.length > 214 || !PACKAGE_NAME_RE.test(name)) {
				throw new PluginInstallError('INVALID_PACKAGE_SPEC', `"${name}" is not an npm package name`)
			}
			const wanted = semver.valid(versionOrTag) ?? versionOrTag
			if (semver.valid(wanted) === null && !DIST_TAG_RE.test(wanted)) {
				throw new PluginInstallError(
					'INVALID_PACKAGE_SPEC',
					`"${versionOrTag}" is neither an exact version nor a tag`,
				)
			}
			const packument = parseResponse(
				PackumentSchema,
				await getJson(name.replace('/', '%2f'), `package "${name}"`),
				'package document',
			)
			const version = pickVersion(packument, wanted)
			const entry = parseResponse(VersionSchema, packument.versions[version], 'version document')
			if (packument.name !== name || entry.name !== name || entry.version !== version) {
				throw new PluginInstallError(
					'MANIFEST_MISMATCH',
					`The npm registry answered for "${entry.name}@${entry.version}" instead of "${name}@${version}"`,
				)
			}
			if (!entry.dist.integrity) {
				throw new PluginInstallError(
					'INTEGRITY_MISMATCH',
					`npm publishes no integrity hash for "${name}@${version}"`,
				)
			}
			const tarball = URL.canParse(entry.dist.tarball) ? new URL(entry.dist.tarball) : undefined
			if (tarball?.origin !== registry.origin) {
				throw new PluginInstallError(
					'REGISTRY_UNAVAILABLE',
					`The tarball of "${name}@${version}" is not hosted on the configured npm registry`,
				)
			}
			const publishedAt = packument.time[version]
			return {
				name,
				version,
				tarballUrl: tarball.href,
				integrity: entry.dist.integrity,
				publishedAt: typeof publishedAt === 'string' ? publishedAt : null,
				// oxlint-disable-next-line no-underscore-dangle -- npm's field name
				publisher: entry._npmUser?.name,
				deprecated:
					typeof entry.deprecated === 'string' && entry.deprecated ? entry.deprecated : undefined,
				hasProvenance: entry.dist.attestations !== undefined,
			}
		},
		download(release, maxBytes) {
			return get(
				release.tarballUrl,
				maxBytes,
				`tarball of "${release.name}@${release.version}"`,
				'ARCHIVE_TOO_LARGE',
			)
		},
		async attestations(release) {
			const what = `attestations of "${release.name}@${release.version}"`
			const path = `-/npm/v1/attestations/${release.name.replace('/', '%2f')}@${release.version}`
			return parseResponse(AttestationsSchema, await getJson(path, what), what).attestations
		},
	}
}
