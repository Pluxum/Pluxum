import { resolve } from 'node:path'
import { z } from 'zod'
import type { ConfigStore } from '../config/store.ts'
import type { SecretStore } from '../secrets/store.ts'
import {
	RuntimeStorageManager,
	type RuntimeLegacyStorageFallback,
	type RuntimeStorageDriverConfig,
} from './storage.ts'

const MEBIBYTE = 1024 * 1024
const MAX_BUCKETS = 64

export function isCredentialFreeS3Endpoint(value: string): boolean {
	try {
		const url = new URL(value)
		return (
			(url.protocol === 'http:' || url.protocol === 'https:') &&
			!url.username &&
			!url.password &&
			!url.search &&
			!url.hash
		)
	} catch {
		return false
	}
}

export const LegacyStorageBucketIdSchema = z
	.string()
	.regex(
		/^[a-z][a-z0-9._-]{0,63}$/,
		'Bucket ID must start with a lowercase letter and contain at most 64 lowercase letters, digits, dots, underscores, or hyphens',
	)

const LegacyS3EndpointSchema = z
	.url()
	.refine(
		isCredentialFreeS3Endpoint,
		'S3 endpoint must use http:// or https:// without credentials, query, or hash',
	)

const NonEmptyNoNul = z
	.string()
	.min(1)
	.refine((value) => !value.includes('\0'), 'Value must not contain NUL')

const LegacyLocalBackendSchema = z.object({
	type: z.literal('local'),
	rootDir: NonEmptyNoNul.default('.pluxel/s3'),
	bucketName: z.string().min(1).max(255).optional(),
	syncWrites: z.boolean().default(true),
})

const LegacyRemoteCredentialsSchema = z.discriminatedUnion('type', [
	z.object({ type: z.literal('anonymous') }),
	z.object({
		type: z.literal('vault'),
		key: NonEmptyNoNul.max(256).optional(),
		namespace: NonEmptyNoNul.max(256).optional(),
	}),
])

const LegacyRemoteBackendSchema = z.object({
	type: z.literal('remote'),
	endpoint: LegacyS3EndpointSchema,
	region: z.string().min(1).max(128).default('auto'),
	credentials: LegacyRemoteCredentialsSchema,
	requestSizeInBytes: z
		.number()
		.int()
		.min(1)
		.default(8 * MEBIBYTE),
	requestAbortTimeout: z.number().int().min(1).default(30_000),
	minPartSize: z
		.number()
		.int()
		.min(5 * MEBIBYTE)
		.max(5 * 1024 * MEBIBYTE)
		.default(8 * MEBIBYTE),
})

export const LegacyStorageBucketSchema = z.object({
	id: LegacyStorageBucketIdSchema,
	backend: z.discriminatedUnion('type', [LegacyLocalBackendSchema, LegacyRemoteBackendSchema]),
})
export type LegacyStorageBucketConfig = z.infer<typeof LegacyStorageBucketSchema>

export const LegacyStorageBucketsSchema = z
	.array(LegacyStorageBucketSchema)
	.min(1, 'At least one S3 bucket is required')
	.max(MAX_BUCKETS, `At most ${MAX_BUCKETS} S3 buckets are allowed`)
	.refine(
		(buckets) => new Set(buckets.map((bucket) => bucket.id)).size === buckets.length,
		'S3 bucket IDs must be unique',
	)

export const MigratedStorageConfigSchema = z.object({
	buckets: LegacyStorageBucketsSchema,
	activeBucketId: LegacyStorageBucketIdSchema.optional(),
	legacyObjectCompat: z.boolean().default(true),
	source: z.string().optional(),
})
export type MigratedStorageConfig = z.infer<typeof MigratedStorageConfigSchema>

export const S3AccessKeyCredentialsSchema = z.object({
	accessKeyId: z
		.string()
		.trim()
		.min(1)
		.max(256)
		.refine((value) => !/[\r\n]/.test(value), 'Invalid accessKeyId'),
	secretAccessKey: z
		.string()
		.trim()
		.min(1)
		.max(4096)
		.refine((value) => !/[\r\n]/.test(value), 'Invalid secretAccessKey'),
})
export type S3AccessKeyCredentials = z.infer<typeof S3AccessKeyCredentialsSchema>

export const DEFAULT_PLUXEL_LOCAL_BUCKET: LegacyStorageBucketConfig = {
	id: 'default',
	backend: {
		type: 'local',
		rootDir: '.pluxel/s3',
		bucketName: 'local',
		syncWrites: true,
	},
}

export function legacyCredentialKey(
	bucketId: string,
	credentials: Readonly<{ key?: string }>,
): string {
	return (
		credentials.key ?? (bucketId === 'default' ? 's3.credentials' : `s3.${bucketId}.credentials`)
	)
}

export function legacySecretKeyCandidates(
	bucketId: string,
	credentials: Readonly<{ key?: string; namespace?: string }>,
): string[] {
	const rawKey = legacyCredentialKey(bucketId, credentials)
	if (credentials.namespace) {
		return [`${credentials.namespace}:${rawKey}`, rawKey]
	}
	return [rawKey, `forum-storage:${rawKey}`]
}

export function parseS3BucketsJson(
	raw: string,
	sourceName = 'S3_BUCKETS',
): LegacyStorageBucketConfig[] {
	let parsed: unknown
	try {
		parsed = JSON.parse(raw)
	} catch (cause) {
		throw new TypeError(`${sourceName} must be valid JSON`, { cause })
	}
	return LegacyStorageBucketsSchema.parse(parsed)
}

export function selectLegacyBucket(
	buckets: readonly LegacyStorageBucketConfig[],
	preferredBucketId = 'default',
): LegacyStorageBucketConfig {
	const selected = buckets.find((bucket) => bucket.id === preferredBucketId)
	if (!selected) {
		const available = buckets.map((bucket) => bucket.id).join(', ')
		throw new Error(
			`Configured storage bucket "${preferredBucketId}" was not found in legacy storage buckets [${available}]`,
		)
	}
	return selected
}

function trimOrUndefined(value: string | undefined): string | undefined {
	const trimmed = value?.trim()
	return trimmed ? trimmed : undefined
}

function parseBooleanFlag(value: string | undefined, fallback: boolean): boolean {
	const normalized = value?.trim().toLowerCase()
	if (!normalized) return fallback
	if (normalized === 'false' || normalized === '0' || normalized === 'no') return false
	if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true
	return fallback
}

function parsePositiveIntEnv(
	env: Readonly<Record<string, string | undefined>>,
	name: string,
	min = 1,
): number | undefined {
	const raw = trimOrUndefined(env[name])
	if (raw === undefined) return undefined
	const parsed = Number(raw)
	if (!Number.isSafeInteger(parsed) || parsed < min) {
		throw new TypeError(`${name} must be an integer >= ${min}`)
	}
	return parsed
}

function readEnvKeyPair(
	env: Readonly<Record<string, string | undefined>>,
	idVar: string,
	secretVar: string,
): S3AccessKeyCredentials | undefined {
	const accessKeyId = trimOrUndefined(env[idVar])
	const secretAccessKey = trimOrUndefined(env[secretVar])
	if ((accessKeyId === undefined) !== (secretAccessKey === undefined)) {
		throw new TypeError(`${idVar} and ${secretVar} must be set together`)
	}
	if (accessKeyId === undefined || secretAccessKey === undefined) return undefined
	return S3AccessKeyCredentialsSchema.parse({ accessKeyId, secretAccessKey })
}

function parseAccessKeyJson(raw: string, label: string): S3AccessKeyCredentials {
	let parsed: unknown
	try {
		parsed = JSON.parse(raw)
	} catch (cause) {
		throw new TypeError(`Invalid JSON in ${label}`, { cause })
	}
	return S3AccessKeyCredentialsSchema.parse(parsed)
}

function localPluxelFallbacks(
	baseDir: string,
	dir: string,
	bucketName: string,
): RuntimeLegacyStorageFallback[] {
	const rootDir = resolve(baseDir, dir)
	return [
		{ type: 'pluxel-local', rootDir, bucketName, plugins: ['attachments'] },
		{ type: 'pluxel-storage-local', rootDir, bucketName, plugins: ['attachments'] },
	]
}

async function findStoredS3Credentials(
	secretStore: SecretStore | undefined,
	candidates: Iterable<string>,
): Promise<S3AccessKeyCredentials | undefined> {
	if (!secretStore) return undefined
	for (const candidate of new Set(candidates)) {
		// oxlint-disable-next-line no-await-in-loop -- ordered lookup stops at first hit
		const raw = await secretStore.get('storage', candidate)
		if (raw !== null) {
			return parseAccessKeyJson(raw, `pluxum.secrets storage/${candidate}`)
		}
	}
	return undefined
}

async function resolveVaultCredentials(
	secretStore: SecretStore | undefined,
	bucketId: string,
	ref: Readonly<{ key?: string; namespace?: string }>,
): Promise<S3AccessKeyCredentials> {
	const candidates = legacySecretKeyCandidates(bucketId, ref)
	if (!secretStore) {
		throw new Error(
			`S3 bucket "${bucketId}" requires credentials (pluxum.secrets storage/${candidates[0]} or PLUXUM_STORAGE_S3_ACCESS_KEY_ID / PLUXUM_STORAGE_S3_SECRET_ACCESS_KEY)`,
		)
	}
	const found = await findStoredS3Credentials(secretStore, candidates)
	if (found) return found
	throw new Error(
		`Missing S3 credentials for bucket "${bucketId}" in pluxum.secrets (tried storage/[${candidates.join(', ')}]); configure via PLUXUM_STORAGE_S3_ACCESS_KEY_ID and PLUXUM_STORAGE_S3_SECRET_ACCESS_KEY or re-run cutover`,
	)
}

async function tryFindAnyStoredS3Credentials(
	secretStore: SecretStore | undefined,
	bucketId: string,
	storedBuckets: readonly LegacyStorageBucketConfig[] | undefined,
): Promise<S3AccessKeyCredentials | undefined> {
	const matched = storedBuckets?.find((bucket) => bucket.id === bucketId)
	const candidates: string[] = [
		...(matched?.backend.type === 'remote' && matched.backend.credentials.type === 'vault'
			? legacySecretKeyCandidates(matched.id, matched.backend.credentials)
			: []),
		...legacySecretKeyCandidates(bucketId, {}),
	]
	return findStoredS3Credentials(secretStore, candidates)
}

function buildExplicitLegacyFallbacks(
	env: Readonly<Record<string, string | undefined>>,
	legacyBaseDir: string,
	legacyCompat: boolean,
): RuntimeLegacyStorageFallback[] {
	if (!legacyCompat) return []
	const out: RuntimeLegacyStorageFallback[] = []
	const legacyLocalDir = trimOrUndefined(env.PLUXUM_STORAGE_LEGACY_LOCAL_DIR)
	if (legacyLocalDir) {
		const bucketName = trimOrUndefined(env.PLUXUM_STORAGE_LEGACY_LOCAL_BUCKET) ?? 'local'
		out.push(...localPluxelFallbacks(legacyBaseDir, legacyLocalDir, bucketName))
	}
	const legacyS3Endpoint = trimOrUndefined(env.PLUXUM_STORAGE_LEGACY_S3_ENDPOINT)
	if (legacyS3Endpoint) {
		const endpoint = LegacyS3EndpointSchema.parse(legacyS3Endpoint)
		const creds = readEnvKeyPair(
			env,
			'PLUXUM_STORAGE_LEGACY_S3_ACCESS_KEY_ID',
			'PLUXUM_STORAGE_LEGACY_S3_SECRET_ACCESS_KEY',
		)
		out.push({
			type: 's3',
			endpoint,
			accessKeyId: creds?.accessKeyId ?? '',
			secretAccessKey: creds?.secretAccessKey ?? '',
			region: trimOrUndefined(env.PLUXUM_STORAGE_LEGACY_S3_REGION) ?? 'auto',
			plugins: ['attachments'],
		})
	}
	return out
}

type RemoteLegacyBackend = Extract<
	LegacyStorageBucketConfig['backend'],
	{ readonly type: 'remote' }
>

async function resolveRemoteBucketS3(
	bucketId: string,
	backend: RemoteLegacyBackend,
	env: Readonly<Record<string, string | undefined>>,
	secretStore: SecretStore | undefined,
	regionOverride?: string,
) {
	const envCreds = readEnvKeyPair(
		env,
		'PLUXUM_STORAGE_S3_ACCESS_KEY_ID',
		'PLUXUM_STORAGE_S3_SECRET_ACCESS_KEY',
	)
	const creds =
		envCreds ??
		(backend.credentials.type === 'vault'
			? await resolveVaultCredentials(secretStore, bucketId, backend.credentials)
			: undefined)
	return {
		type: 's3' as const,
		endpoint: backend.endpoint,
		accessKeyId: creds?.accessKeyId ?? '',
		secretAccessKey: creds?.secretAccessKey ?? '',
		region: regionOverride ?? backend.region,
		requestSizeInBytes: backend.requestSizeInBytes,
		requestAbortTimeout: backend.requestAbortTimeout,
		minPartSize: backend.minPartSize,
	}
}

export interface ResolveRuntimeStorageOptions {
	readonly dataDir: string
	readonly env?: Readonly<Record<string, string | undefined>>
	readonly configStore?: ConfigStore
	readonly secretStore?: SecretStore
	readonly legacyBaseDir?: string
}

export interface ResolvedRuntimeStorage {
	readonly manager: RuntimeStorageManager
	readonly driver: RuntimeStorageDriverConfig
	readonly legacyFallbacks: readonly RuntimeLegacyStorageFallback[]
	readonly source: 'env-s3' | 'env-dir' | 'env-s3-buckets' | 'stored-config' | 'default-local'
	readonly activeBucketId?: string
}

/**
 * Resolves runtime storage from v2 `PLUXUM_STORAGE_*` env vars, legacy `S3_BUCKETS` env,
 * or cutover-migrated `pluxum.config['storage']` + `pluxum.secrets['storage']`, while
 * attaching unprefixed / Pluxel-local object path fallbacks for `attachments`.
 */
export async function resolveRuntimeStorage(
	options: ResolveRuntimeStorageOptions,
): Promise<ResolvedRuntimeStorage> {
	const env = options.env ?? process.env
	const legacyBaseDir = options.legacyBaseDir ?? process.cwd()

	const [storedStorageRaw, attachmentsConfigRaw] = options.configStore
		? await Promise.all([
				options.configStore.get('storage'),
				options.configStore.get('attachments'),
			])
		: [null, null]

	const storedStorage = storedStorageRaw
		? MigratedStorageConfigSchema.parse(storedStorageRaw.value)
		: undefined

	const attachmentsBucketId =
		attachmentsConfigRaw &&
		typeof attachmentsConfigRaw.value === 'object' &&
		attachmentsConfigRaw.value !== null &&
		typeof Reflect.get(attachmentsConfigRaw.value, 'bucketId') === 'string'
			? String(Reflect.get(attachmentsConfigRaw.value, 'bucketId'))
			: undefined

	const activeBucketId =
		trimOrUndefined(env.PLUXUM_STORAGE_S3_BUCKET_ID) ??
		attachmentsBucketId ??
		storedStorage?.activeBucketId ??
		'default'

	const legacyCompat = parseBooleanFlag(
		env.PLUXUM_STORAGE_LEGACY_COMPAT,
		storedStorage?.legacyObjectCompat ?? true,
	)
	const explicitFallbacks = buildExplicitLegacyFallbacks(env, legacyBaseDir, legacyCompat)
	const hasExplicitLegacyLocal = Boolean(trimOrUndefined(env.PLUXUM_STORAGE_LEGACY_LOCAL_DIR))
	const hasExplicitLegacyS3 = Boolean(trimOrUndefined(env.PLUXUM_STORAGE_LEGACY_S3_ENDPOINT))

	const finish = (
		driver: RuntimeStorageDriverConfig,
		legacyFallbacks: readonly RuntimeLegacyStorageFallback[],
		source: ResolvedRuntimeStorage['source'],
		bucketId = activeBucketId,
	): ResolvedRuntimeStorage => ({
		manager: new RuntimeStorageManager(driver, { legacyFallbacks }),
		driver,
		legacyFallbacks,
		source,
		activeBucketId: bucketId,
	})

	const envS3Endpoint = trimOrUndefined(env.PLUXUM_STORAGE_S3_ENDPOINT)
	if (envS3Endpoint) {
		const endpoint = LegacyS3EndpointSchema.parse(envS3Endpoint)
		const envCreds = readEnvKeyPair(
			env,
			'PLUXUM_STORAGE_S3_ACCESS_KEY_ID',
			'PLUXUM_STORAGE_S3_SECRET_ACCESS_KEY',
		)
		const anonymous = parseBooleanFlag(env.PLUXUM_STORAGE_S3_ANONYMOUS, false)
		const creds =
			envCreds ??
			(anonymous
				? undefined
				: await tryFindAnyStoredS3Credentials(
						options.secretStore,
						activeBucketId,
						storedStorage?.buckets,
					))

		const driver: RuntimeStorageDriverConfig = {
			type: 's3',
			endpoint,
			accessKeyId: creds?.accessKeyId ?? '',
			secretAccessKey: creds?.secretAccessKey ?? '',
			region: trimOrUndefined(env.PLUXUM_STORAGE_S3_REGION) ?? 'auto',
			requestSizeInBytes: parsePositiveIntEnv(env, 'PLUXUM_STORAGE_S3_REQUEST_SIZE_BYTES'),
			requestAbortTimeout: parsePositiveIntEnv(env, 'PLUXUM_STORAGE_S3_REQUEST_ABORT_TIMEOUT_MS'),
			minPartSize: parsePositiveIntEnv(env, 'PLUXUM_STORAGE_S3_MIN_PART_SIZE_BYTES', 5 * MEBIBYTE),
		}

		const fallbacks: RuntimeLegacyStorageFallback[] = [...explicitFallbacks]
		if (legacyCompat) {
			fallbacks.unshift({ type: 'unprefixed', plugins: ['attachments'] })
			const storedBucket = !hasExplicitLegacyLocal
				? storedStorage?.buckets.find((b) => b.id === activeBucketId)
				: undefined
			if (storedBucket?.backend.type === 'local') {
				fallbacks.push(
					...localPluxelFallbacks(
						legacyBaseDir,
						storedBucket.backend.rootDir,
						storedBucket.backend.bucketName ?? storedBucket.id,
					),
				)
			}
		}

		return finish(driver, fallbacks, 'env-s3')
	}

	const envStorageDir = trimOrUndefined(env.PLUXUM_STORAGE_DIR)
	if (envStorageDir) {
		const driver: RuntimeStorageDriverConfig = {
			type: 'local',
			rootDir: resolve(envStorageDir),
		}
		const fallbacks: RuntimeLegacyStorageFallback[] = [...explicitFallbacks]
		if (legacyCompat && storedStorage) {
			const storedBucket = storedStorage.buckets.find((b) => b.id === activeBucketId)
			if (storedBucket?.backend.type === 'local' && !hasExplicitLegacyLocal) {
				fallbacks.push(
					...localPluxelFallbacks(
						legacyBaseDir,
						storedBucket.backend.rootDir,
						storedBucket.backend.bucketName ?? storedBucket.id,
					),
				)
			} else if (storedBucket?.backend.type === 'remote' && !hasExplicitLegacyS3) {
				fallbacks.push({
					...(await resolveRemoteBucketS3(
						storedBucket.id,
						storedBucket.backend,
						env,
						options.secretStore,
					)),
					plugins: ['attachments'],
				})
			}
		}
		return finish(driver, fallbacks, 'env-dir')
	}

	const resolveFromBuckets = async (
		buckets: readonly LegacyStorageBucketConfig[],
		source: 'env-s3-buckets' | 'stored-config',
	): Promise<ResolvedRuntimeStorage> => {
		const bucket = selectLegacyBucket(buckets, activeBucketId)
		if (bucket.backend.type === 'remote') {
			const driver = await resolveRemoteBucketS3(
				bucket.id,
				bucket.backend,
				env,
				options.secretStore,
				trimOrUndefined(env.PLUXUM_STORAGE_S3_REGION),
			)
			const fallbacks: RuntimeLegacyStorageFallback[] = legacyCompat
				? [{ type: 'unprefixed', plugins: ['attachments'] }, ...explicitFallbacks]
				: []
			return finish(driver, fallbacks, source, bucket.id)
		}

		const driver: RuntimeStorageDriverConfig = {
			type: 'local',
			rootDir: resolve(options.dataDir, 'storage'),
		}
		const fallbacks: RuntimeLegacyStorageFallback[] = legacyCompat
			? [
					...(hasExplicitLegacyLocal
						? []
						: localPluxelFallbacks(
								legacyBaseDir,
								bucket.backend.rootDir,
								bucket.backend.bucketName ?? bucket.id,
							)),
					...explicitFallbacks,
				]
			: []
		return finish(driver, fallbacks, source, bucket.id)
	}

	const envS3BucketsRaw = trimOrUndefined(env.S3_BUCKETS)
	if (envS3BucketsRaw) {
		return resolveFromBuckets(parseS3BucketsJson(envS3BucketsRaw, 'S3_BUCKETS'), 'env-s3-buckets')
	}

	if (storedStorage) {
		return resolveFromBuckets(storedStorage.buckets, 'stored-config')
	}

	return finish(
		{ type: 'local', rootDir: resolve(options.dataDir, 'storage') },
		explicitFallbacks,
		'default-local',
	)
}
