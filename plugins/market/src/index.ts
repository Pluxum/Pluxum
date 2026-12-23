import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import type { ForumApiService, ForumAuth } from '@pluxum/core'
import { failure, type Principal } from '@pluxum/domain'
import {
	createNpmRegistryClient,
	createSigstoreVerify,
	DEFAULT_NPM_REGISTRY,
	generateSafetyListKey,
	signSafetyList,
	type NpmRegistryClient,
	type SafetyListKey,
	type SigstoreVerify,
} from '@pluxum/runtime'
import { definePlugin, isUniqueViolation, type ForumResult, type PluginHttp } from '@pluxum/sdk'
import { Result } from 'better-result'
import { and, asc, desc, eq, inArray, isNull, lt, sql } from 'drizzle-orm'
import type { JWTVerifyGetKey } from 'jose'
import semver from 'semver'
import { z } from 'zod'

import {
	Catalog,
	ListingInfo,
	PluginDetail,
	Registered,
	ReviewDesk,
	type Advisory,
	type CatalogEntry,
	type Finding,
} from './contract.ts'
import { advisories, packages, reports, safetyList, tables, versions } from './database.ts'
import { githubKeys, readActionsToken } from './github.ts'
import { inspectVersion, reasonsToHold, type Inspection } from './inspect.ts'
import { migrationsDir } from './migrations.ts'
import { findVulnerabilities, type Vulnerability } from './osv.ts'
import {
	ADVISORY_LEVELS,
	EXT_ID,
	PAGE_SIZE,
	REASON_MAX,
	REPORT_MAX,
	REVIEW_NODE,
	type AdvisoryLevel,
} from './shared.ts'

export { EXT_ID as MARKET_EXT_ID, REVIEW_NODE as MARKET_REVIEW_NODE } from './shared.ts'

export const MARKET_MIGRATIONS_DIR = migrationsDir('market')
export const SAFETY_LIST_FILE = 'safety-list.jws'
/** Secret record with the key that signs the safety list, as the JSON of a `SafetyListKey`. */
const SIGNING_KEY = 'signingKey'

const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000
const LIST_LIFETIME_MS = 30 * DAY_MS
const PACKUMENT_BYTES = 16 * 1024 * 1024
/** Work of one poll. What is left over waits for the next one. */
const PACKAGES_PER_POLL = 100
const VERSIONS_PER_PACKAGE = 5
const VULN_CHECKS_PER_POLL = 50

type PackageRow = typeof packages.$inferSelect
type VersionRow = typeof versions.$inferSelect
type AdvisoryRow = typeof advisories.$inferSelect

/** What the plugin talks to outside this process; tests put their own servers here. */
export interface MarketRemotes {
	readonly fetch: PluginHttp['fetch']
	readonly registryUrl: string
	readonly registry: NpmRegistryClient
	readonly verify: SigstoreVerify
	readonly githubKeys: JWTVerifyGetKey
}

const Config = z.object({
	signingKey: z
		.string()
		.optional()
		.meta({
			title: '安全清单签名密钥',
			description:
				'一般不用填，首次使用时自动生成。更换为备用密钥时，填 scripts/safety-list-key.mjs 输出的那一行。',
			'x-ui': { widget: 'password' },
		}),
})

const StoredKey = z.object({
	kid: z.string().regex(/^[\w.-]+$/),
	x: z.string().min(1),
	d: z.string().min(1),
})

const Packument = z.object({
	versions: z
		.record(
			z.string(),
			z.object({ deprecated: z.union([z.string(), z.boolean()]).optional() }).loose(),
		)
		.default({}),
	time: z.record(z.string(), z.unknown()).default({}),
})

const PackageName = z
	.string()
	.max(214)
	.regex(/^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/)

const ActionsInput = z.object({ package: PackageName, token: z.string().min(1).max(8192) })
const SearchInput = z.object({
	q: z.string().trim().max(100).default(''),
	page: z.coerce.number().int().min(1).max(10_000).default(1),
})
const AdvisoryInput = z.object({
	package: PackageName,
	versions: z
		.string()
		.trim()
		.min(1)
		.max(1000)
		.refine((range) => semver.validRange(range) !== null),
	level: z.enum(ADVISORY_LEVELS),
	reason: z
		.object({ 'zh-CN': z.string().trim().max(REASON_MAX), en: z.string().trim().max(REASON_MAX) })
		.partial()
		.refine((reason) => Boolean(reason['zh-CN'] || reason.en)),
	fixedIn: z
		.string()
		.refine((version) => semver.valid(version) === version)
		.optional(),
	replacement: PackageName.optional(),
	url: z
		.url({ protocol: /^https$/ })
		.max(1000)
		.optional(),
})
const Done = z.object({ ok: z.literal(true) })
const done = () => Result.ok({ ok: true } as const)

const iso = (date: Date | null) => date?.toISOString() ?? null
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
const outdated = (message: string) => Result.err({ code: 'not_found', message } as const)
const refuse = (message: string) => Result.err({ code: 'invalid', message } as const)
const notFound = (entity: 'plugin' | 'report' | 'file' = 'plugin') =>
	Result.err(failure('not_found', 'entity.not_found', { entity }))

const severity = (level: AdvisoryLevel) => ADVISORY_LEVELS.indexOf(level)
const stopsInstall = (level: AdvisoryLevel | null) => level === 'blocked' || level === 'malicious'

function toAdvisory(row: AdvisoryRow): Advisory {
	return {
		id: `PXA-${row.number}`,
		package: row.package,
		versions: row.versions,
		level: row.level,
		reason: row.reason,
		...(row.fixedIn === null ? {} : { fixedIn: row.fixedIn }),
		...(row.replacement === null ? {} : { replacement: row.replacement }),
		...(row.url === null ? {} : { url: row.url }),
		publishedAt: row.publishedAt.toISOString(),
	}
}

function worstOf(recalls: readonly Advisory[], version: string): AdvisoryLevel | null {
	return recalls
		.filter((recall) => semver.satisfies(version, recall.versions, { includePrerelease: true }))
		.map((recall) => recall.level)
		.reduce<AdvisoryLevel | null>(
			(worst, level) => (worst === null || severity(level) > severity(worst) ? level : worst),
			null,
		)
}

/** Newest first; releases before pre-releases, which nobody gets unless there is nothing else. */
function byVersion(a: VersionRow, b: VersionRow): number {
	const early = Number(semver.prerelease(a.version) !== null)
	const otherEarly = Number(semver.prerelease(b.version) !== null)
	return early - otherEarly || semver.rcompare(a.version, b.version)
}

function byPackage<T extends Readonly<{ package: string }>>(items: readonly T[]): Map<string, T[]> {
	const groups = new Map<string, T[]>()
	for (const item of items) {
		const group = groups.get(item.package)
		if (group) group.push(item)
		else groups.set(item.package, [item])
	}
	return groups
}

interface ListedPlugin {
	readonly entry: CatalogEntry
	readonly current: VersionRow
	readonly versions: readonly VersionRow[]
	readonly recalls: readonly Advisory[]
	readonly haystack: string
}

function listPlugin(
	pkg: PackageRow,
	rows: readonly VersionRow[],
	recalls: readonly Advisory[],
): ListedPlugin[] {
	const usable = rows
		.filter((row) => !stopsInstall(worstOf(recalls, row.version)))
		.toSorted(byVersion)
	const [current] = usable
	if (!current) return []
	return [
		{
			current,
			versions: usable,
			recalls,
			haystack: [pkg.pluginId, pkg.name, current.description, ...Object.values(current.title)]
				.join('\n')
				.toLowerCase(),
			entry: {
				id: pkg.pluginId,
				package: pkg.name,
				title: current.title,
				description: current.description,
				category: current.category,
				version: current.version,
				engine: current.engine,
				publishedAt: iso(current.publishedAt),
				repositoryUrl: pkg.repositoryUrl,
				reviewed: current.reviewed,
				deprecated: current.deprecated,
				advisory: worstOf(recalls, current.version),
			},
		},
	]
}

/**
 * The plugin market of the official site: a catalogue of npm packages their authors listed, and a
 * signed list of recalled versions. It stores no packages; forums install from npm themselves.
 */
export class ForumMarketPlugin extends definePlugin({
	id: 'market',
	inject: ['forum', 'api', 'auth'],
	config: Config,
	database: tables,
}) {
	private remotes!: MarketRemotes
	/** The catalogue in memory, until something changes. */
	private catalog: Promise<readonly ListedPlugin[]> | undefined
	private signing: Promise<unknown> = Promise.resolve()

	protected createRemotes(): MarketRemotes {
		return {
			fetch: this.ctx.http.fetch.bind(this.ctx.http),
			registryUrl: DEFAULT_NPM_REGISTRY,
			registry: createNpmRegistryClient(),
			verify: createSigstoreVerify({
				tufCachePath: resolve(process.env.PLUXUM_DATA_DIR?.trim() || '.pluxum-data', 'market/tuf'),
			}),
			githubKeys: githubKeys(),
		}
	}

	protected now(): number {
		return Date.now()
	}

	override async setup(): Promise<void> {
		this.remotes = this.createRemotes()
		this.forum.registerUiSlots({ id: EXT_ID, slots: [] })
		this.forum.registerPermissions({
			id: EXT_ID,
			label: '插件市场',
			nodes: [
				{
					node: REVIEW_NODE,
					label: '审核插件',
					description:
						'审核插件版本、处理举报，以及召回插件。召回会影响所有使用安全清单的站点。还需要能进入管理后台',
					default: 'admin',
				},
			],
		})
		this.forum.registerPaletteCommands({
			id: EXT_ID,
			commands: [
				{ id: 'market', label: '插件市场', keywords: ['market', 'plugins'], href: '/market' },
				{
					id: 'review',
					label: '插件审核',
					keywords: ['market', 'review'],
					href: '/admin/market/review',
					permission: REVIEW_NODE,
				},
			],
		})
		this.forum.registerFooterLinks({
			id: EXT_ID,
			group: '插件',
			links: [{ label: '插件市场', href: '/market' }],
		})
		this.registerActions(this.api)
		await this.ctx.jobs.every('15m', 'poll', () => this.poll())
		await this.refreshSafetyList()
	}

	private registerActions(api: ForumApiService): void {
		api.registerExtFile({
			extId: EXT_ID,
			read: async ({ fileId, ifNoneMatch }) => {
				if (fileId !== SAFETY_LIST_FILE) return notFound('file')
				const [row] = await this.ctx.db.select().from(safetyList)
				if (!row) return notFound('file')
				const etag = `"${row.sequence}"`
				if (ifNoneMatch?.replace(/^W\//, '') === etag) return Result.ok('not_modified')
				return Result.ok({
					body: new TextEncoder().encode(row.jws),
					contentType: 'application/jose',
					filename: SAFETY_LIST_FILE,
					etag,
				})
			},
		})
		api.registerExtAction({
			extId: EXT_ID,
			action: 'search',
			method: 'GET',
			login: false,
			input: SearchInput,
			output: Catalog,
			handle: async ({ principal, input }) => {
				const found = await this.search(input.q, input.page)
				return Result.ok(
					this.forum.can(principal, REVIEW_NODE)
						? { ...found, waiting: await this.countWaiting() }
						: found,
				)
			},
		})
		api.registerExtAction({
			extId: EXT_ID,
			action: 'plugin',
			method: 'GET',
			login: false,
			input: z.object({ id: z.string().max(100) }),
			output: PluginDetail,
			handle: ({ input }) => this.detail(input.id),
		})
		api.registerExtAction({
			extId: EXT_ID,
			action: 'listing-info',
			method: 'GET',
			login: false,
			input: z.object({}),
			output: ListingInfo,
			handle: async () => {
				return Result.ok({ origin: this.publicOrigin() })
			},
		})
		api.registerExtAction({
			extId: EXT_ID,
			action: 'register',
			method: 'POST',
			login: false,
			input: ActionsInput,
			output: Registered,
			handle: ({ input }) => this.register(input.package, input.token),
		})
		api.registerExtAction({
			extId: EXT_ID,
			action: 'withdraw',
			method: 'POST',
			login: false,
			input: ActionsInput,
			output: Done,
			handle: ({ input }) => this.withdraw(input.package, input.token),
		})
		api.registerExtAction({
			extId: EXT_ID,
			action: 'report',
			method: 'POST',
			login: true,
			input: z.object({
				id: z.string().max(100),
				reason: z.string().trim().min(1).max(REPORT_MAX),
			}),
			output: Done,
			handle: ({ principal, input }) => this.report(principal, input.id, input.reason),
		})

		// For reviewers only.
		api.registerExtAction({
			extId: EXT_ID,
			action: 'desk',
			method: 'GET',
			login: true,
			input: z.object({}),
			output: ReviewDesk,
			handle: ({ principal }) =>
				this.asReviewer(principal, async () => Result.ok(await this.desk())),
		})
		api.registerExtAction({
			extId: EXT_ID,
			action: 'decide',
			method: 'POST',
			login: true,
			input: z.object({
				package: PackageName,
				version: z.string().max(256),
				approve: z.boolean(),
				note: z.string().trim().max(REASON_MAX).optional(),
			}),
			output: Done,
			handle: ({ principal, input }) =>
				this.asReviewer(principal, (reviewer) => this.decide(reviewer, input)),
		})
		api.registerExtAction({
			extId: EXT_ID,
			action: 'recall',
			method: 'POST',
			login: true,
			input: AdvisoryInput,
			output: Done,
			handle: ({ principal, input }) =>
				this.asReviewer(principal, async (reviewer) => {
					await this.ctx.db.insert(advisories).values({ ...input, createdBy: reviewer })
					this.ctx.log.warn('Plugin recalled', { ...input, by: reviewer })
					await this.changed()
					return done()
				}),
		})
		api.registerExtAction({
			extId: EXT_ID,
			action: 'withdraw-recall',
			method: 'POST',
			login: true,
			input: z.object({ id: z.string().regex(/^PXA-\d{1,9}$/) }),
			output: Done,
			handle: ({ principal, input }) =>
				this.asReviewer(principal, async (reviewer) => {
					const [row] = await this.ctx.db
						.update(advisories)
						.set({ withdrawnAt: new Date(this.now()), withdrawnBy: reviewer })
						.where(
							and(
								eq(advisories.number, Number(input.id.slice('PXA-'.length))),
								isNull(advisories.withdrawnAt),
							),
						)
						.returning()
					if (!row) return outdated('这条召回不存在，或已经撤销')
					this.ctx.log.warn('Plugin recall withdrawn', { id: input.id, by: reviewer })
					await this.changed()
					return done()
				}),
		})
		api.registerExtAction({
			extId: EXT_ID,
			action: 'resolve-report',
			method: 'POST',
			login: true,
			input: z.object({ id: z.uuid() }),
			output: Done,
			handle: ({ principal, input }) =>
				this.asReviewer(principal, async (reviewer) => {
					const [row] = await this.ctx.db
						.update(reports)
						.set({ resolvedAt: new Date(this.now()), resolvedBy: reviewer })
						.where(and(eq(reports.id, input.id), isNull(reports.resolvedAt)))
						.returning()
					return row ? done() : notFound('report')
				}),
		})
	}

	private async asReviewer<T>(
		principal: Principal,
		run: (reviewer: string) => Promise<ForumResult<T>>,
	): Promise<ForumResult<T>> {
		if (principal.userId === null || !this.forum.can(principal, REVIEW_NODE)) {
			return Result.err(failure('forbidden', 'permission.denied'))
		}
		return run(principal.userId)
	}

	// ---- Catalogue

	private listed(): Promise<readonly ListedPlugin[]> {
		if (this.catalog) return this.catalog
		const loading = this.loadCatalog()
		this.catalog = loading
		loading.catch(() => {
			if (this.catalog === loading) this.catalog = undefined
		})
		return loading
	}

	private async loadCatalog(): Promise<readonly ListedPlugin[]> {
		const [pkgs, rows, recalls] = await Promise.all([
			this.ctx.db.select().from(packages).where(eq(packages.status, 'active')),
			this.ctx.db.select().from(versions).where(eq(versions.status, 'listed')),
			this.activeRecalls(),
		])
		const rowsOf = byPackage(rows)
		const recallsOf = byPackage(recalls)
		return pkgs
			.flatMap((pkg) => listPlugin(pkg, rowsOf.get(pkg.name) ?? [], recallsOf.get(pkg.name) ?? []))
			.toSorted((a, b) =>
				(b.entry.publishedAt ?? '').localeCompare(a.entry.publishedAt ?? '', 'en'),
			)
	}

	private async activeRecalls(): Promise<Advisory[]> {
		const rows = await this.ctx.db
			.select()
			.from(advisories)
			.where(isNull(advisories.withdrawnAt))
			.orderBy(asc(advisories.number))
		return rows.map(toAdvisory)
	}

	private async search(query: string, page: number): Promise<Catalog> {
		const words = query.toLowerCase().split(/\s+/).filter(Boolean)
		const found = (await this.listed()).filter(({ haystack }) =>
			words.every((word) => haystack.includes(word)),
		)
		return {
			items: found.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(({ entry }) => entry),
			total: found.length,
			pageSize: PAGE_SIZE,
		}
	}

	private async detail(id: string): Promise<ForumResult<PluginDetail>> {
		const plugin = (await this.listed()).find(({ entry }) => entry.id === id)
		if (!plugin) return notFound()
		const { entry, current, recalls } = plugin
		return Result.ok({
			...entry,
			publisher: current.publisher,
			capabilities: current.capabilities,
			hasBrowserCode: current.hasBrowserCode,
			totalBytes: current.totalBytes,
			versions: plugin.versions.map((row) => ({
				version: row.version,
				publishedAt: iso(row.publishedAt),
				reviewed: row.reviewed,
				advisory: worstOf(recalls, row.version),
			})),
			advisories: recalls.toSorted((a, b) => severity(b.level) - severity(a.level)),
		})
	}

	/** To be called after every change to what is listed or recalled. */
	private async changed(): Promise<void> {
		this.catalog = undefined
		await this.refreshSafetyList()
	}

	private publicOrigin(): string | null {
		const auth: ForumAuth = this.auth
		return auth.publicOrigin()
	}

	// ---- Listing, asked for by an author's GitHub Actions job

	private async callerOf(token: string) {
		const audience = this.publicOrigin()
		if (audience === null) {
			return Result.err({
				code: 'unavailable',
				message: 'This site has no public address',
			} as const)
		}
		try {
			const caller = await readActionsToken(token, audience, this.remotes.githubKeys)
			if (!caller) {
				return Result.err({
					code: 'forbidden',
					message: `Not a valid GitHub Actions identity token for ${audience}`,
				} as const)
			}
			const rate = await this.ctx.rates.consume(`actions:${caller.id}`, 20, HOUR_MS)
			return rate.allowed
				? Result.ok(caller)
				: Result.err({ code: 'rate_limited', message: 'Too many requests, try later' } as const)
		} catch (error) {
			this.ctx.log.warn('GitHub keys unavailable', { error })
			return Result.err({ code: 'unavailable', message: 'GitHub could not be reached' } as const)
		}
	}

	private async register(name: string, token: string): Promise<ForumResult<Registered>> {
		const calling = await this.callerOf(token)
		if (calling.isErr()) return Result.err(calling.error)
		const caller = calling.value

		let inspection: Inspection
		let vulns: readonly Vulnerability[]
		try {
			inspection = await inspectVersion(this.remotes.registry, this.remotes.verify, name)
			vulns = await findVulnerabilities(this.remotes.fetch, name, inspection.row.version)
		} catch (error) {
			if (error instanceof Error && Reflect.get(error, 'code') === 'PACKAGE_NOT_FOUND') {
				return refuse(error.message)
			}
			this.ctx.log.warn('Could not check a package for listing', { package: name, error })
			return Result.err({ code: 'unavailable', message: messageOf(error) } as const)
		}
		const { row, refusal, pluginId } = inspection
		if (refusal || pluginId === null || !row.repositoryId || !row.ownerId || !row.repositoryUrl) {
			const { code, detail } = refusal ?? { code: 'no-provenance' as const, detail: undefined }
			return refuse(
				`${name}@${row.version} cannot be listed: ${code}${detail ? ` (${detail})` : ''}`,
			)
		}
		if (row.repositoryId !== caller.id) {
			return Result.err({
				code: 'forbidden',
				message: `${name}@${row.version} was built by ${row.repositoryUrl}, not by ${caller.name}`,
			} as const)
		}

		const [known] = await this.ctx.db.select().from(packages).where(eq(packages.name, name))
		const now = new Date(this.now())
		if (known) {
			if (known.pluginId !== pluginId) {
				return refuse(`${name} is listed as plugin "${known.pluginId}", not "${pluginId}"`)
			}
			await this.ctx.db
				.update(packages)
				.set({ status: 'active', ...(known.status === 'withdrawn' ? { watchFrom: now } : {}) })
				.where(eq(packages.name, name))
		} else {
			try {
				await this.ctx.db.insert(packages).values({
					name,
					pluginId,
					repositoryUrl: row.repositoryUrl,
					repositoryId: row.repositoryId,
					ownerId: row.ownerId,
					registeredAt: now,
					watchFrom: row.publishedAt ?? now,
				})
			} catch (error) {
				if (!isUniqueViolation(error)) throw error
				return refuse(`Plugin ID "${pluginId}" is taken`)
			}
		}
		const [pkg] = await this.ctx.db.select().from(packages).where(eq(packages.name, name))
		if (!pkg) throw new Error(`Package "${name}" was not stored`)
		const stored = await this.store(pkg, inspection, vulns)
		await this.changed()
		return Result.ok({
			package: name,
			id: pluginId,
			version: stored.version,
			status: stored.status,
			findings: stored.findings,
		})
	}

	private async withdraw(name: string, token: string) {
		const calling = await this.callerOf(token)
		if (calling.isErr()) return Result.err(calling.error)
		const [row] = await this.ctx.db
			.update(packages)
			.set({ status: 'withdrawn' })
			.where(and(eq(packages.name, name), eq(packages.repositoryId, calling.value.id)))
			.returning()
		if (!row) return notFound()
		await this.changed()
		return done()
	}

	// ---- Checks

	/** Keeps a checked version, listing it when nothing needs a person. A known one stays as it is. */
	private async store(
		pkg: PackageRow,
		inspection: Inspection,
		vulns: readonly Vulnerability[],
	): Promise<VersionRow> {
		const siblings = await this.ctx.db.select().from(versions).where(eq(versions.package, pkg.name))
		const known = siblings.find((row) => row.version === inspection.row.version)
		if (known) return known
		const previous = siblings.filter((row) => row.status === 'listed').toSorted(byVersion)[0]
		const refusal: Finding | null =
			inspection.refusal ??
			(inspection.pluginId === pkg.pluginId
				? null
				: { code: 'plugin-id-changed', detail: inspection.pluginId ?? undefined })
		const findings = refusal
			? [refusal]
			: [
					...reasonsToHold(inspection, pkg, previous),
					...vulns.map(({ id }): Finding => ({ code: 'vulnerability', detail: id })),
				]
		const now = new Date(this.now())
		const [row] = await this.ctx.db
			.insert(versions)
			.values({
				...inspection.row,
				status: refusal ? 'refused' : findings.length > 0 ? 'held' : 'listed',
				findings,
				checkedAt: now,
				vulnsCheckedAt: now,
			})
			.onConflictDoNothing()
			.returning()
		await this.blockMalware(pkg.name, inspection.row.version, vulns)
		if (row) return row
		const [other] = await this.ctx.db
			.select()
			.from(versions)
			.where(and(eq(versions.package, pkg.name), eq(versions.version, inspection.row.version)))
		if (!other) throw new Error(`Version ${pkg.name}@${inspection.row.version} was not stored`)
		return other
	}

	/** Malware is blocked at once; only a person may call it malicious, which stops running plugins. */
	private async blockMalware(
		name: string,
		version: string,
		vulns: readonly Vulnerability[],
	): Promise<void> {
		const malware = vulns.filter(({ malicious }) => malicious)
		if (malware.length === 0) return
		await this.ctx.db
			.insert(advisories)
			.values(
				malware.map(({ id, summary }) => ({
					package: name,
					versions: version,
					level: 'blocked' as const,
					reason: {
						'zh-CN': 'OSV 漏洞库将它列为恶意软件，等待人工确认',
						en: summary.slice(0, REASON_MAX) || 'Listed as malware by OSV, awaiting review',
					},
					url: `https://osv.dev/vulnerability/${encodeURIComponent(id)}`,
					source: id,
				})),
			)
			.onConflictDoNothing()
	}

	/** Looks for new versions of every listed package and for news about the listed versions. */
	async poll(): Promise<void> {
		const due = await this.ctx.db
			.select()
			.from(packages)
			.where(eq(packages.status, 'active'))
			.orderBy(sql`${packages.polledAt} ASC NULLS FIRST`)
			.limit(PACKAGES_PER_POLL)
		for (const pkg of due) {
			let update: Partial<PackageRow>
			try {
				// oxlint-disable-next-line no-await-in-loop -- one request at a time is polite to npm
				update = { etag: await this.pollPackage(pkg), pollError: null }
			} catch (error) {
				this.ctx.log.warn('Could not poll a package', { package: pkg.name, error })
				update = { etag: null, pollError: messageOf(error).slice(0, 500) }
			}
			// oxlint-disable-next-line no-await-in-loop -- as above
			await this.ctx.db
				.update(packages)
				.set({ ...update, polledAt: new Date(this.now()) })
				.where(eq(packages.name, pkg.name))
		}
		await this.recheckVulnerabilities()
		await this.changed()
	}

	/** Checks what is new since the last poll; the ETag to send next time, `null` to ask in full. */
	private async pollPackage(pkg: PackageRow): Promise<string | null> {
		const url = new URL(pkg.name.replace('/', '%2f'), this.remotes.registryUrl)
		const response = await this.remotes.fetch(url.href, {
			headers: pkg.etag === null ? {} : { 'if-none-match': pkg.etag },
			maxResponseBytes: PACKUMENT_BYTES,
			timeoutMs: 30_000,
		})
		if (response.status === 304) return pkg.etag
		if (!response.ok && response.status !== 404) throw new Error(`npm answered ${response.status}`)
		const packument = Packument.parse(response.ok ? await response.json() : {})
		if (response.status === 404) await response.body?.cancel()

		const known = await this.ctx.db.select().from(versions).where(eq(versions.package, pkg.name))
		for (const row of known) {
			const published = packument.versions[row.version]
			const deprecated =
				typeof published?.deprecated === 'string' && published.deprecated !== ''
					? published.deprecated
					: null
			const gone = !published && (row.status === 'listed' || row.status === 'held')
			if (!gone && (!published || deprecated === row.deprecated)) continue
			// oxlint-disable-next-line no-await-in-loop -- rarely more than one
			await this.ctx.db
				.update(versions)
				.set(gone ? { status: 'gone' } : { deprecated })
				.where(and(eq(versions.package, pkg.name), eq(versions.version, row.version)))
		}

		const seen = new Set(known.map((row) => row.version))
		const publishedAt = (version: string) => Date.parse(String(packument.time[version]))
		const fresh = Object.keys(packument.versions)
			.filter((version) => !seen.has(version) && publishedAt(version) > pkg.watchFrom.getTime())
			.toSorted((a, b) => publishedAt(a) - publishedAt(b))
		for (const version of fresh.slice(0, VERSIONS_PER_PACKAGE)) {
			// oxlint-disable-next-line no-await-in-loop -- each is compared with the ones before it
			const inspection = await inspectVersion(
				this.remotes.registry,
				this.remotes.verify,
				pkg.name,
				version,
			)
			// oxlint-disable-next-line no-await-in-loop -- as above
			const vulns = await findVulnerabilities(this.remotes.fetch, pkg.name, version)
			// oxlint-disable-next-line no-await-in-loop -- as above
			await this.store(pkg, inspection, vulns)
		}
		return fresh.length > VERSIONS_PER_PACKAGE ? null : response.headers.get('etag')
	}

	/** A listed version OSV has news about is taken off until a reviewer has looked at it. */
	private async recheckVulnerabilities(): Promise<void> {
		const due = await this.ctx.db
			.select()
			.from(versions)
			.where(
				and(
					eq(versions.status, 'listed'),
					lt(versions.vulnsCheckedAt, new Date(this.now() - DAY_MS)),
				),
			)
			.orderBy(asc(versions.vulnsCheckedAt))
			.limit(VULN_CHECKS_PER_POLL)
		for (const row of due) {
			const isRow = and(eq(versions.package, row.package), eq(versions.version, row.version))
			try {
				// oxlint-disable-next-line no-await-in-loop -- one request at a time
				const vulns = await findVulnerabilities(this.remotes.fetch, row.package, row.version)
				const news = vulns.filter(({ id }) => !row.acceptedVulns.includes(id))
				// oxlint-disable-next-line no-await-in-loop -- as above
				await this.blockMalware(row.package, row.version, news)
				// oxlint-disable-next-line no-await-in-loop -- as above
				await this.ctx.db
					.update(versions)
					.set({
						vulnsCheckedAt: new Date(this.now()),
						...(news.length > 0
							? {
									status: 'held' as const,
									findings: news.map(({ id }): Finding => ({ code: 'vulnerability', detail: id })),
								}
							: {}),
					})
					.where(isRow)
			} catch (error) {
				this.ctx.log.warn('Could not ask OSV; trying again at the next poll', { error })
				return
			}
		}
	}

	// ---- Review

	private async report(principal: Principal, id: string, reason: string) {
		if (principal.userId === null) return Result.err(failure('unauthenticated', 'auth.required'))
		const plugin = (await this.listed()).find(({ entry }) => entry.id === id)
		if (!plugin) return notFound()
		const rate = await this.ctx.rates.consume(`report:${principal.userId}`, 5, HOUR_MS)
		if (!rate.allowed) {
			const seconds = Math.max(1, Math.ceil(rate.retryAfterMs / 1000))
			return Result.err(failure('rate_limited', 'rate.limited', { bucket: 'messages', seconds }))
		}
		await this.ctx.db
			.insert(reports)
			.values({ package: plugin.entry.package, reporterId: principal.userId, reason })
		return done()
	}

	private async decide(
		reviewer: string,
		input: Readonly<{ package: string; version: string; approve: boolean; note?: string }>,
	) {
		const isRow = and(eq(versions.package, input.package), eq(versions.version, input.version))
		const [row] = await this.ctx.db.select().from(versions).where(isRow)
		if (!row || !(row.status === 'held' || (!input.approve && row.status === 'listed'))) {
			return outdated('这个版本已经处理过了，请刷新页面')
		}
		const { repositoryUrl, repositoryId, ownerId } = row
		await this.ctx.db.transaction(async (tx) => {
			await tx
				.update(versions)
				.set({
					status: input.approve ? 'listed' : 'rejected',
					reviewed: input.approve,
					reviewedBy: reviewer,
					reviewedAt: new Date(this.now()),
					reviewNote: input.note ?? null,
					...(input.approve
						? {
								acceptedVulns: [
									...row.acceptedVulns,
									...row.findings.flatMap(({ code, detail }) =>
										code === 'vulnerability' && detail !== undefined ? [detail] : [],
									),
								],
							}
						: {}),
				})
				.where(isRow)
			// Whoever approves a version from another repository accepts that repository.
			if (input.approve && repositoryUrl && repositoryId && ownerId) {
				await tx
					.update(packages)
					.set({ repositoryUrl, repositoryId, ownerId })
					.where(eq(packages.name, input.package))
			}
		})
		this.ctx.log.info('Plugin version reviewed', { ...input, by: reviewer })
		await this.changed()
		return done()
	}

	private async countWaiting(): Promise<number> {
		const [held, open] = await Promise.all([
			this.ctx.db.$count(versions, eq(versions.status, 'held')),
			this.ctx.db.$count(reports, isNull(reports.resolvedAt)),
		])
		return held + open
	}

	private async desk(): Promise<ReviewDesk> {
		const [held, pkgs, open, recalls, [list], key] = await Promise.all([
			this.ctx.db
				.select()
				.from(versions)
				.where(eq(versions.status, 'held'))
				.orderBy(asc(versions.checkedAt)),
			this.ctx.db.select().from(packages),
			this.ctx.db
				.select()
				.from(reports)
				.where(isNull(reports.resolvedAt))
				.orderBy(desc(reports.createdAt))
				.limit(100),
			this.activeRecalls(),
			this.ctx.db.select().from(safetyList),
			this.signingKey().catch(() => null),
		])
		const names = [...new Set(held.map((row) => row.package))]
		const siblings =
			names.length === 0
				? []
				: await this.ctx.db
						.select()
						.from(versions)
						.where(and(inArray(versions.package, names), eq(versions.status, 'listed')))
		const pluginIds = new Map(pkgs.map((pkg) => [pkg.name, pkg.pluginId]))
		return {
			held: held.map((row) => ({
				package: row.package,
				id: pluginIds.get(row.package) ?? row.package,
				version: row.version,
				previous:
					siblings.filter((other) => other.package === row.package).toSorted(byVersion)[0]
						?.version ?? null,
				title: row.title,
				description: row.description,
				publisher: row.publisher,
				publishedAt: iso(row.publishedAt),
				repositoryUrl: row.repositoryUrl,
				engine: row.engine,
				capabilities: row.capabilities,
				hasBrowserCode: row.hasBrowserCode,
				totalBytes: row.totalBytes,
				findings: row.findings,
			})),
			reports: open.map((row) => ({
				id: row.id,
				package: row.package,
				pluginId: pluginIds.get(row.package) ?? null,
				reason: row.reason,
				createdAt: row.createdAt.toISOString(),
			})),
			advisories: recalls.toReversed(),
			failing: pkgs.flatMap(({ name, status, pollError }) =>
				status === 'active' && pollError !== null ? [{ package: name, error: pollError }] : [],
			),
			safetyList:
				list && key
					? {
							sequence: list.sequence,
							issuedAt: list.issuedAt.toISOString(),
							key: `${key.kid}:${key.x}`,
							url: `${this.publicOrigin() ?? '<origin>'}/api/forum/ext/${EXT_ID}/files/${SAFETY_LIST_FILE}`,
						}
					: null,
		}
	}

	// ---- Safety list

	/** The key that signs the list, made on first use. Rejects while secrets cannot be read. */
	private async signingKey(): Promise<SafetyListKey> {
		const stored = await this.ctx.secrets.get(SIGNING_KEY)
		if (stored !== null) return StoredKey.parse(JSON.parse(stored))
		const day = new Date(this.now()).toISOString().slice(0, 10)
		const made = await generateSafetyListKey(`market-${day}`)
		await this.ctx.secrets.set(SIGNING_KEY, JSON.stringify(made))
		this.ctx.log.info('Made a key to sign the safety list with', { key: `${made.kid}:${made.x}` })
		return made
	}

	/**
	 * Signs the list again when it changed or is a day old. A failure is logged and leaves the last
	 * list in place; the next poll tries again.
	 */
	private refreshSafetyList(): Promise<void> {
		const run = this.signing.then(async () => {
			try {
				await this.signIfNeeded()
			} catch (error) {
				this.ctx.log.error('Could not sign the safety list', { error })
			}
			return undefined
		})
		this.signing = run
		return run
	}

	private async signIfNeeded(): Promise<void> {
		const key = await this.signingKey()
		const [recalls, reviewed, [last]] = await Promise.all([
			this.activeRecalls(),
			this.ctx.db
				.select({
					package: versions.package,
					version: versions.version,
					integrity: versions.integrity,
				})
				.from(versions)
				.where(and(eq(versions.status, 'listed'), eq(versions.reviewed, true)))
				.orderBy(asc(versions.package), asc(versions.version)),
			this.ctx.db.select().from(safetyList),
		])
		const contentHash = createHash('sha256')
			.update(JSON.stringify([key.kid, key.x, recalls, reviewed]))
			.digest('hex')
		const now = this.now()
		if (last?.contentHash === contentHash && now - last.issuedAt.getTime() < DAY_MS) return
		// Counted from the clock, so a database restored from a backup does not fall behind the
		// lists forums already have.
		const sequence = Math.max((last?.sequence ?? 0) + 1, Math.floor(now / 1000))
		const issuedAt = new Date(now)
		const jws = await signSafetyList(
			{
				sequence,
				issuedAt: issuedAt.toISOString(),
				expiresAt: new Date(now + LIST_LIFETIME_MS).toISOString(),
				advisories: recalls,
				reviewed,
			},
			key,
		)
		const values = { sequence, contentHash, jws, issuedAt }
		await this.ctx.db
			.insert(safetyList)
			.values({ id: 1, ...values })
			.onConflictDoUpdate({ target: safetyList.id, set: values })
	}
}
