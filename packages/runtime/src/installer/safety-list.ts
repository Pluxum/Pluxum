import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { CompactSign, compactVerify, exportJWK, generateKeyPair, importJWK } from 'jose'
import semver from 'semver'
import { z } from 'zod'
import { isEnoent } from '../internal.ts'

/** `typ` of the signed file, so that nothing else signed with the same key passes for a list. */
export const SAFETY_LIST_TYPE = 'pluxum-safety-list'

/** Default official Pluxum safety list published by `Pluxum/registry`. */
export const DEFAULT_SAFETY_LIST_URL = 'https://registry.pluxum.dev/safety-list.jws'

/** Built-in Ed25519 public keys (online signing key + offline spare key). */
export const DEFAULT_SAFETY_LIST_KEYS: Readonly<Record<string, string>> = {
	'reg-2026-1': 'qUjNxNwXbYl9Fk4mvCnvRnWtdEIdhlnuselWXpdqWNc',
	'spare-2026-1': '1MW1qgw-FPsTL7CvOp3rqoXIbAIjDEpC4w6RB4_PWBo',
}

export const DEFAULT_SAFETY_LIST_SOURCE: SafetyListSource = {
	url: DEFAULT_SAFETY_LIST_URL,
	keys: DEFAULT_SAFETY_LIST_KEYS,
}

const DISABLED_VALUES = new Set(['none', 'off', 'false', '0'])

const MAX_LIST_BYTES = 8 * 1024 * 1024
const REQUEST_TIMEOUT_MS = 15_000

/** Mildest first. The two last ones refuse an install; the last one also stops a running plugin. */
export const ADVISORY_LEVELS = ['abandoned', 'vulnerable', 'blocked', 'malicious'] as const

export type PluginAdvisoryLevel = (typeof ADVISORY_LEVELS)[number]

const HttpsUrl = z.url({ protocol: /^https$/ })

const AdvisorySchema = z.object({
	id: z.string().min(1).max(64),
	/** npm package name; it need not be listed on the market. */
	package: z.string().min(1).max(214),
	/** semver range of the affected versions. */
	versions: z
		.string()
		.max(1000)
		.refine((range) => semver.validRange(range) !== null, 'must be a semver range')
		.default('*'),
	level: z.enum(ADVISORY_LEVELS),
	/** What is wrong, by language. */
	reason: z.record(z.string(), z.string().max(2000)).default({}),
	/** First version without the problem. */
	fixedIn: z.string().max(256).optional(),
	/** npm package to move to. */
	replacement: z.string().max(214).optional(),
	url: HttpsUrl.optional(),
	publishedAt: z.iso.datetime({ offset: true }),
})

export type PluginAdvisory = Readonly<z.infer<typeof AdvisorySchema>>

const ReviewedReleaseSchema = z.object({
	package: z.string(),
	version: z.string(),
	/** The tarball that was reviewed. npm never changes a published version, but this need not trust it. */
	integrity: z.string().min(1),
})

const PayloadSchema = z.object({
	format: z.literal(1),
	/** Grows with every list, so an old one cannot be served again. */
	sequence: z.int().positive(),
	issuedAt: z.iso.datetime({ offset: true }),
	expiresAt: z.iso.datetime({ offset: true }),
	// Entries are read one by one: a newer market may add kinds this version does not know.
	advisories: z.array(z.unknown()),
	reviewed: z.array(z.unknown()).default([]),
})

export interface SafetyListSource {
	readonly url: string
	/** Ed25519 public keys (base64url) by key ID. The list is signed with one of them. */
	readonly keys: Readonly<Record<string, string>>
}

/** What a market puts on its safety list; `z.input`, so defaults may be left out. */
export interface SafetyListContent {
	readonly sequence: number
	readonly issuedAt: string
	readonly expiresAt: string
	readonly advisories: ReadonlyArray<Readonly<z.input<typeof AdvisorySchema>>>
	readonly reviewed: ReadonlyArray<Readonly<z.input<typeof ReviewedReleaseSchema>>>
}

/** An Ed25519 key pair for signing safety lists; `x` is the public half, both are base64url. */
export interface SafetyListKey {
	readonly kid: string
	readonly x: string
	readonly d: string
}

export async function generateSafetyListKey(kid: string): Promise<SafetyListKey> {
	const { privateKey } = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true })
	const { x, d } = await exportJWK(privateKey)
	if (x === undefined || d === undefined) throw new Error('The generated key is incomplete')
	return { kid, x, d }
}

/** Signs a list the way `PluginSafetyList` checks it. Throws when a host could not read an entry. */
export async function signSafetyList(
	content: SafetyListContent,
	{ kid, x, d }: SafetyListKey,
): Promise<string> {
	const payload = {
		...PayloadSchema.parse({ format: 1, ...content }),
		advisories: content.advisories.map((entry) => AdvisorySchema.parse(entry)),
		reviewed: content.reviewed.map((entry) => ReviewedReleaseSchema.parse(entry)),
	}
	return new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
		.setProtectedHeader({ alg: 'EdDSA', kid, typ: SAFETY_LIST_TYPE })
		.sign(await importJWK({ kty: 'OKP', crv: 'Ed25519', x, d }, 'EdDSA'))
}

export interface SafetyListStatus {
	readonly sequence: number | null
	readonly issuedAt: string | null
	/** Past its date the list still applies, but newer recalls may be missing. */
	readonly expired: boolean
	/** Last time the market answered, in this process. */
	readonly checkedAt: string | null
	/** Why the last check failed. */
	readonly error: string | null
}

interface VerifiedList {
	readonly jws: string
	readonly sequence: number
	readonly issuedAt: string
	readonly expiresAt: number
	readonly advisories: ReadonlyMap<string, readonly PluginAdvisory[]>
	/** Integrity by `name@version`. */
	readonly reviewed: ReadonlyMap<string, string>
	/** Entries this version could not read. */
	readonly skipped: number
}

/** Checks the signature of a safety list and reads it. Throws when either does not hold up. */
async function verifySafetyList(
	jws: string,
	keys: SafetyListSource['keys'],
): Promise<VerifiedList> {
	const { payload, protectedHeader } = await compactVerify(
		jws,
		({ kid }) => {
			const x = kid !== undefined && Object.hasOwn(keys, kid) ? keys[kid] : undefined
			if (x === undefined) throw new Error(`The safety list is signed with an unknown key "${kid}"`)
			return importJWK({ kty: 'OKP', crv: 'Ed25519', x }, 'EdDSA')
		},
		{ algorithms: ['EdDSA'] },
	)
	if (protectedHeader.typ !== SAFETY_LIST_TYPE) {
		throw new Error('The signed file is not a safety list')
	}
	const parsed = PayloadSchema.safeParse(JSON.parse(new TextDecoder().decode(payload)))
	if (!parsed.success) {
		throw new Error(`The safety list cannot be read: ${z.prettifyError(parsed.error)}`)
	}
	const { sequence, issuedAt, expiresAt } = parsed.data
	const advisories = new Map<string, PluginAdvisory[]>()
	const reviewed = new Map<string, string>()
	let skipped = 0
	for (const raw of parsed.data.advisories) {
		const entry = AdvisorySchema.safeParse(raw)
		if (!entry.success) {
			skipped += 1
			continue
		}
		const known = advisories.get(entry.data.package)
		if (known) known.push(entry.data)
		else advisories.set(entry.data.package, [entry.data])
	}
	for (const raw of parsed.data.reviewed) {
		const entry = ReviewedReleaseSchema.safeParse(raw)
		if (entry.success) {
			reviewed.set(`${entry.data.package}@${entry.data.version}`, entry.data.integrity)
		} else skipped += 1
	}
	return {
		jws,
		sequence,
		issuedAt,
		expiresAt: Date.parse(expiresAt),
		advisories,
		reviewed,
		skipped,
	}
}

export function blocksInstall(advisory: PluginAdvisory): boolean {
	return advisory.level === 'blocked' || advisory.level === 'malicious'
}

export interface PluginSafetyListOptions extends SafetyListSource {
	/** Keeps the last list, signature included, so that recalls hold when the market is down. */
	readonly cacheFile: string
	readonly warn: (message: string, context: Readonly<Record<string, unknown>>) => void
	readonly now?: () => number
}

/**
 * The signed list of recalled and reviewed releases. Hosts download all of it and look up their own
 * plugins, so nobody learns what a site has installed.
 */
export class PluginSafetyList {
	readonly #options: PluginSafetyListOptions
	readonly #now: () => number
	#list: VerifiedList | undefined
	#etag: string | undefined
	#checkedAt: number | undefined
	#error: string | undefined
	#refreshing: Promise<boolean> | undefined

	constructor(options: PluginSafetyListOptions) {
		this.#options = options
		this.#now = options.now ?? (() => Date.now())
	}

	/** Reads the list the last process kept. */
	async load(): Promise<void> {
		const { cacheFile, keys, warn } = this.#options
		try {
			this.#use(await verifySafetyList(await readFile(cacheFile, 'utf8'), keys))
		} catch (error) {
			if (!isEnoent(error)) warn('The cached plugin safety list is unusable', { error })
		}
	}

	/** Asks the market for a newer list and tells whether there was one. Failing keeps the old list. */
	refresh(timeoutMs: number = REQUEST_TIMEOUT_MS): Promise<boolean> {
		this.#refreshing ??= this.#refresh(timeoutMs).finally(() => {
			this.#refreshing = undefined
		})
		return this.#refreshing
	}

	/** What is known about a release, worst first. */
	advisoriesFor(packageName: string, version: string): readonly PluginAdvisory[] {
		return (this.#list?.advisories.get(packageName) ?? [])
			.filter((advisory) =>
				semver.satisfies(version, advisory.versions, { includePrerelease: true }),
			)
			.toSorted((a, b) => ADVISORY_LEVELS.indexOf(b.level) - ADVISORY_LEVELS.indexOf(a.level))
	}

	/** Whether the market reviewed exactly this tarball. A list past its date vouches for nothing. */
	isReviewed(packageName: string, version: string, integrity: string): boolean {
		return (
			!this.#expired() && this.#list?.reviewed.get(`${packageName}@${version}`) === integrity.trim()
		)
	}

	status(): SafetyListStatus {
		return {
			sequence: this.#list?.sequence ?? null,
			issuedAt: this.#list?.issuedAt ?? null,
			expired: this.#expired(),
			checkedAt: this.#checkedAt === undefined ? null : new Date(this.#checkedAt).toISOString(),
			error: this.#error ?? null,
		}
	}

	#expired(): boolean {
		return this.#list !== undefined && this.#list.expiresAt <= this.#now()
	}

	#use(list: VerifiedList): void {
		this.#list = list
		if (list.skipped > 0) {
			this.#options.warn('The plugin safety list has entries this version cannot read', {
				skipped: list.skipped,
			})
		}
	}

	async #refresh(timeoutMs: number): Promise<boolean> {
		try {
			const jws = await this.#download(timeoutMs)
			const changed = jws !== null && jws !== this.#list?.jws
			if (changed) await this.#accept(jws)
			this.#checkedAt = this.#now()
			this.#error = undefined
			return changed
		} catch (error) {
			this.#etag = undefined
			this.#error = error instanceof Error ? error.message : String(error)
			this.#options.warn('Could not update the plugin safety list', { error })
			return false
		}
	}

	async #accept(jws: string): Promise<void> {
		const { cacheFile, keys } = this.#options
		const next = await verifySafetyList(jws, keys)
		const current = this.#list
		if (current && next.sequence <= current.sequence) {
			throw new Error(
				`The market served safety list ${next.sequence}, this host already has ${current.sequence}`,
			)
		}
		this.#use(next)
		await mkdir(dirname(cacheFile), { recursive: true })
		await writeFile(`${cacheFile}.tmp`, jws)
		await rename(`${cacheFile}.tmp`, cacheFile)
	}

	/** The list as served, or `null` when it is the one this process fetched before. */
	async #download(timeoutMs: number): Promise<string | null> {
		const response = await fetch(this.#options.url, {
			signal: AbortSignal.timeout(timeoutMs),
			headers: {
				'user-agent': 'pluxum-plugin-installer',
				...(this.#etag === undefined ? {} : { 'if-none-match': this.#etag }),
			},
		})
		if (response.status === 304) return null
		if (!response.ok || !response.body) {
			throw new Error(`The market answered ${response.status} for the safety list`)
		}
		const chunks: Uint8Array[] = []
		let bytes = 0
		for await (const chunk of response.body) {
			bytes += chunk.byteLength
			if (bytes > MAX_LIST_BYTES) {
				throw new Error(`The safety list is larger than ${MAX_LIST_BYTES} bytes`)
			}
			chunks.push(chunk)
		}
		this.#etag = response.headers.get('etag') ?? undefined
		return Buffer.concat(chunks).toString('utf8').trim()
	}
}

/**
 * Reads `PLUXUM_SAFETY_LIST_URL` and `PLUXUM_SAFETY_LIST_KEYS` (`<key id>:<base64url>`, comma
 * separated). Defaults to the official Pluxum registry safety list when both are unset; set
 * `PLUXUM_SAFETY_LIST_URL=none` (or `off` / `false`) to disable recalls explicitly. A
 * half-configured custom list throws.
 */
export function parseSafetyListEnv(
	env: Readonly<Record<string, string | undefined>>,
): SafetyListSource | undefined {
	const url = env.PLUXUM_SAFETY_LIST_URL?.trim() ?? ''
	const rawKeys = env.PLUXUM_SAFETY_LIST_KEYS?.trim() ?? ''
	if (DISABLED_VALUES.has(url.toLowerCase())) return undefined
	if (url === '' && rawKeys === '') return DEFAULT_SAFETY_LIST_SOURCE
	const keys = Object.fromEntries(
		rawKeys.split(',').map((entry): [string, string] => {
			const [kid = '', key = ''] = entry.trim().split(':', 2)
			if (kid === '' || Buffer.from(key, 'base64url').byteLength !== 32) {
				throw new Error(
					'PLUXUM_SAFETY_LIST_KEYS must name an Ed25519 public key as "<key id>:<base64url>"',
				)
			}
			return [kid, key]
		}),
	)
	if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) {
		throw new Error('PLUXUM_SAFETY_LIST_URL must be an http(s) URL')
	}
	return { url, keys }
}
