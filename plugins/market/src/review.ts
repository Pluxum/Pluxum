// The people's side of the market: members report plugins, reviewers decide and recall.
import { failure } from '@pluxum/domain'
import { isUniqueViolation, type ForumResult } from '@pluxum/sdk'
import { Result } from 'better-result'
import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm'
import semver from 'semver'

import { activeRecalls, byPackage, byVersion, type MarketCatalog } from './catalog.ts'
import { HOUR_MS, iso, type MarketContext, type PackageRow, type VersionRow } from './context.ts'
import type {
	DecidedVersion,
	LookupPackage,
	PackageStatus,
	RecallPreview,
	ReviewDesk,
} from './contract.ts'
import { advisories, packages, reports, versions } from './database.ts'
import type { SafetyListSigner } from './safety-list.ts'
import type { VersionStatus } from './shared.ts'

const REPORTS_SHOWN = 100
const DECISIONS_SHOWN = 20
const MATCHES_SHOWN = 20

export interface Decision {
	readonly package: string
	readonly version: string
	readonly approve: boolean
	readonly note?: string
}

export type Recall = Omit<typeof advisories.$inferInsert, 'number' | 'createdBy' | 'source'>

const done = () => Result.ok({ ok: true } as const)
const isVersion = (version: string) => semver.valid(version) === version
const outdated = () => Result.err(failure('conflict', 'market.outdated'))

function lookupOf(pkg: PackageRow, rows: readonly VersionRow[]): LookupPackage {
	return {
		package: pkg.name,
		id: pkg.pluginId,
		status: pkg.status,
		versions: rows.toSorted(byVersion).map((row) => ({
			version: row.version,
			status: row.status,
			reviewed: row.reviewed,
			publishedAt: iso(row.publishedAt),
		})),
	}
}

/** A decision can be turned around, so an approved version can be taken off and the reverse. */
const DECIDABLE: Readonly<Record<'approve' | 'reject', VersionStatus[]>> = {
	approve: ['held', 'rejected'],
	reject: ['held', 'listed'],
}

export class PluginReviews {
	private readonly ctx: MarketContext
	private readonly catalog: MarketCatalog
	private readonly signer: SafetyListSigner

	constructor(ctx: MarketContext, catalog: MarketCatalog, signer: SafetyListSigner) {
		this.ctx = ctx
		this.catalog = catalog
		this.signer = signer
	}

	async report(reporterId: string, id: string, reason: string): Promise<ForumResult<{ ok: true }>> {
		const plugin = await this.catalog.find(id)
		if (!plugin) return Result.err(failure('not_found', 'entity.not_found', { entity: 'plugin' }))
		const name = plugin.entry.package
		const waiting = await this.ctx.db.$count(
			reports,
			and(
				eq(reports.package, name),
				eq(reports.reporterId, reporterId),
				isNull(reports.resolvedAt),
			),
		)
		if (waiting > 0) return Result.err(failure('conflict', 'report.duplicate'))
		const rate = await this.ctx.rates.consume(`report:${reporterId}`, 5, HOUR_MS)
		if (!rate.allowed) {
			const seconds = Math.max(1, Math.ceil(rate.retryAfterMs / 1000))
			return Result.err(failure('rate_limited', 'rate.limited', { bucket: 'reports', seconds }))
		}
		await this.ctx.db.insert(reports).values({ package: name, reporterId, reason })
		return done()
	}

	async resolveReport(reviewer: string, id: string): Promise<ForumResult<{ ok: true }>> {
		const [row] = await this.ctx.db
			.update(reports)
			.set({ resolvedAt: new Date(this.ctx.now()), resolvedBy: reviewer })
			.where(and(eq(reports.id, id), isNull(reports.resolvedAt)))
			.returning()
		return row ? done() : outdated()
	}

	async decide(reviewer: string, input: Decision): Promise<ForumResult<{ ok: true }>> {
		const { approve } = input
		const isRow = and(
			eq(versions.package, input.package),
			eq(versions.version, input.version),
			inArray(versions.status, DECIDABLE[approve ? 'approve' : 'reject']),
		)
		let outcome:
			| { ok: true }
			| { ok: false; code: 'outdated' }
			| { ok: false; code: 'taken'; pluginId: string }
		try {
			outcome = await this.ctx.db.transaction(async (tx) => {
				// Locked, so that of two reviewers who decide at once the second is told.
				const [row] = await tx.select().from(versions).where(isRow).for('update')
				if (!row) return { ok: false as const, code: 'outdated' as const }

				const [pkg] = await tx
					.select()
					.from(packages)
					.where(eq(packages.name, input.package))
					.for('update')
				if (!pkg) return { ok: false as const, code: 'outdated' as const }

				const existingListed = approve
					? await tx
							.select()
							.from(versions)
							.where(and(eq(versions.package, input.package), eq(versions.status, 'listed')))
					: []
				const newestListed = existingListed.toSorted(byVersion)[0]

				if (approve && pkg.status === 'active' && !pkg.claimed) {
					const [other] = await tx
						.select({ name: packages.name })
						.from(packages)
						.where(
							and(
								eq(packages.pluginId, pkg.pluginId),
								eq(packages.claimed, true),
								ne(packages.name, pkg.name),
							),
						)
					if (other) {
						return { ok: false as const, code: 'taken' as const, pluginId: pkg.pluginId }
					}
				}

				const accepted = row.findings.flatMap(({ code, detail }) =>
					code === 'vulnerability' && detail !== undefined ? [detail] : [],
				)
				await tx
					.update(versions)
					.set({
						status: approve ? 'listed' : 'rejected',
						reviewed: approve,
						reviewedBy: reviewer,
						reviewedAt: new Date(this.ctx.now()),
						reviewNote: input.note || null,
						...(approve
							? { acceptedVulns: [...new Set([...row.acceptedVulns, ...accepted])] }
							: {}),
					})
					.where(isRow)

				if (approve) {
					// Only the newest (or first) approved version may transfer repository ownership.
					const isNewestOrEqual = newestListed === undefined || byVersion(row, newestListed) <= 0
					const { repositoryUrl, repositoryId, ownerId } = row
					await tx
						.update(packages)
						.set({
							...(pkg.status === 'active' ? { claimed: true } : {}),
							...(isNewestOrEqual && repositoryUrl && repositoryId && ownerId
								? { repositoryUrl, repositoryId, ownerId }
								: {}),
						})
						.where(eq(packages.name, input.package))
				} else {
					const remaining = await tx.$count(
						versions,
						and(eq(versions.package, input.package), eq(versions.status, 'listed')),
					)
					if (remaining === 0 && pkg.claimed) {
						await tx
							.update(packages)
							.set({ claimed: false })
							.where(eq(packages.name, input.package))
					}
				}
				return { ok: true as const }
			})
		} catch (error) {
			if (!isUniqueViolation(error)) throw error
			return Result.err({
				code: 'conflict',
				message: `Plugin ID for "${input.package}" is already claimed by another package`,
			} as const)
		}
		if (!outcome.ok) {
			if (outcome.code === 'taken') {
				return Result.err({
					code: 'conflict',
					message: `Plugin ID "${outcome.pluginId}" is already claimed by another package`,
				} as const)
			}
			return outdated()
		}
		this.ctx.log.info('Plugin version reviewed', { ...input, by: reviewer })
		await this.ctx.changed()
		return done()
	}

	async lookupPackage(name: string): Promise<ForumResult<LookupPackage>> {
		const found = await this.findPackage(name)
		if (!found) return Result.err(failure('not_found', 'entity.not_found', { entity: 'plugin' }))
		return Result.ok(lookupOf(found.pkg, found.rows))
	}

	async packageStatus(name: string): Promise<ForumResult<PackageStatus>> {
		const found = await this.findPackage(name)
		if (!found) return Result.err(failure('not_found', 'entity.not_found', { entity: 'plugin' }))
		const { pkg, rows } = found
		return Result.ok({
			package: pkg.name,
			id: pkg.pluginId,
			status: pkg.status,
			versions: rows.toSorted(byVersion).map((row) => ({
				version: row.version,
				status: row.status,
				reviewed: row.reviewed,
				note: row.status === 'rejected' ? row.reviewNote : null,
				publishedAt: iso(row.publishedAt),
			})),
		})
	}

	/** Packages whose name or plugin ID contains `query`, whatever the case; exact matches first. */
	async searchPackages(query: string): Promise<ForumResult<LookupPackage[]>> {
		const needle = query.toLowerCase()
		// `%`, `_` and `\` are searched for as themselves.
		const pattern = `%${needle.replaceAll(/[\\%_]/g, '\\$&')}%`
		const exact = sql`(lower(${packages.name}) = ${needle} or lower(${packages.pluginId}) = ${needle})`
		const pkgs = await this.ctx.db
			.select()
			.from(packages)
			.where(or(ilike(packages.name, pattern), ilike(packages.pluginId, pattern)))
			.orderBy(desc(exact), asc(packages.name))
			.limit(MATCHES_SHOWN)
		if (pkgs.length === 0) return Result.ok([])
		const names = pkgs.map((pkg) => pkg.name)
		const rows = byPackage(
			await this.ctx.db.select().from(versions).where(inArray(versions.package, names)),
		)
		return Result.ok(pkgs.map((pkg) => lookupOf(pkg, rows.get(pkg.name) ?? [])))
	}

	private async findPackage(name: string) {
		const [pkg] = await this.ctx.db.select().from(packages).where(eq(packages.name, name))
		if (!pkg) return undefined
		const rows = await this.ctx.db.select().from(versions).where(eq(versions.package, name))
		return { pkg, rows }
	}

	async previewRecall(name: string, range: string): Promise<ForumResult<RecallPreview>> {
		if (semver.validRange(range) === null) {
			return Result.err(failure('invalid', 'market.range_invalid'))
		}
		const [pkg] = await this.ctx.db.select().from(packages).where(eq(packages.name, name))
		if (!pkg) {
			return Result.ok({ package: name, exists: false, matchingVersions: [] })
		}
		const rows = await this.ctx.db.select().from(versions).where(eq(versions.package, name))
		const matchingVersions = rows
			.toSorted(byVersion)
			.filter((row) => semver.satisfies(row.version, range, { includePrerelease: true }))
			.map((row) => row.version)
		return Result.ok({ package: name, exists: true, matchingVersions })
	}

	async recall(reviewer: string, recall: Recall): Promise<ForumResult<{ ok: true }>> {
		if (semver.validRange(recall.versions) === null) {
			return Result.err(failure('invalid', 'market.range_invalid'))
		}
		if (typeof recall.fixedIn === 'string' && !isVersion(recall.fixedIn)) {
			return Result.err(failure('invalid', 'market.version_invalid'))
		}
		const [pkg] = await this.ctx.db
			.select({ name: packages.name })
			.from(packages)
			.where(eq(packages.name, recall.package))
		if (!pkg) {
			return Result.err(failure('not_found', 'entity.not_found', { entity: 'plugin' }))
		}
		await this.ctx.db.insert(advisories).values({ ...recall, createdBy: reviewer })
		this.ctx.log.warn('Plugin recalled', { ...recall, by: reviewer })
		await this.ctx.changed()
		return done()
	}

	async updateRecall(
		reviewer: string,
		number: number,
		patch: Readonly<{
			reason?: Record<string, string>
			fixedIn?: string | null
			replacement?: string | null
			url?: string | null
		}>,
	): Promise<ForumResult<{ ok: true }>> {
		if (typeof patch.fixedIn === 'string' && !isVersion(patch.fixedIn)) {
			return Result.err(failure('invalid', 'market.version_invalid'))
		}
		const set: Partial<typeof advisories.$inferInsert> = {}
		if (patch.reason !== undefined) set.reason = patch.reason
		if (patch.fixedIn !== undefined) set.fixedIn = patch.fixedIn
		if (patch.replacement !== undefined) set.replacement = patch.replacement
		if (patch.url !== undefined) set.url = patch.url
		if (Object.keys(set).length === 0) return done()
		const [row] = await this.ctx.db
			.update(advisories)
			.set(set)
			.where(and(eq(advisories.number, number), isNull(advisories.withdrawnAt)))
			.returning()
		if (!row) return outdated()
		this.ctx.log.warn('Plugin recall updated', { number, ...patch, by: reviewer })
		await this.ctx.changed()
		return done()
	}

	async withdrawRecall(reviewer: string, number: number): Promise<ForumResult<{ ok: true }>> {
		const [row] = await this.ctx.db
			.update(advisories)
			.set({ withdrawnAt: new Date(this.ctx.now()), withdrawnBy: reviewer })
			.where(and(eq(advisories.number, number), isNull(advisories.withdrawnAt)))
			.returning()
		if (!row) return outdated()
		this.ctx.log.warn('Plugin recall withdrawn', { number, by: reviewer })
		await this.ctx.changed()
		return done()
	}

	/** Versions and reports that wait for a reviewer. */
	async countWaiting(): Promise<number> {
		const [held, open] = await Promise.all([
			this.ctx.db.$count(versions, eq(versions.status, 'held')),
			this.ctx.db.$count(reports, isNull(reports.resolvedAt)),
		])
		return held + open
	}

	async desk(): Promise<ReviewDesk> {
		const { db } = this.ctx
		const [held, decided, pkgs, open, listed, recalls, safetyList] = await Promise.all([
			db
				.select()
				.from(versions)
				.where(eq(versions.status, 'held'))
				.orderBy(asc(versions.checkedAt)),
			db
				.select()
				.from(versions)
				.where(
					and(inArray(versions.status, ['listed', 'rejected']), isNotNull(versions.reviewedAt)),
				)
				.orderBy(desc(versions.reviewedAt))
				.limit(DECISIONS_SHOWN),
			db.select().from(packages),
			db
				.select()
				.from(reports)
				.where(isNull(reports.resolvedAt))
				.orderBy(desc(reports.createdAt))
				.limit(REPORTS_SHOWN),
			this.catalog.shown(),
			activeRecalls(this.ctx),
			this.signer.describe(),
		])
		const names = [...new Set(held.map((row) => row.package))]
		const siblings = byPackage(
			names.length === 0
				? []
				: await db
						.select()
						.from(versions)
						.where(and(inArray(versions.package, names), eq(versions.status, 'listed'))),
		)
		const pluginIds = new Map(pkgs.map((pkg) => [pkg.name, pkg.pluginId]))
		const idOf = (name: string) => pluginIds.get(name) ?? name
		return {
			held: held.map((row) => ({
				package: row.package,
				id: idOf(row.package),
				version: row.version,
				previous: siblings.get(row.package)?.toSorted(byVersion)[0]?.version ?? null,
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
				listed: listed.get(row.package) ?? null,
				reason: row.reason,
				createdAt: row.createdAt.toISOString(),
			})),
			decided: decided.flatMap((row): DecidedVersion[] =>
				(row.status === 'listed' || row.status === 'rejected') && row.reviewedAt !== null
					? [
							{
								package: row.package,
								id: idOf(row.package),
								version: row.version,
								title: row.title,
								status: row.status,
								note: row.reviewNote,
								decidedAt: row.reviewedAt.toISOString(),
							},
						]
					: [],
			),
			advisories: recalls.toReversed(),
			failing: pkgs.flatMap(({ name, status, pollError }) =>
				status === 'active' && pollError !== null ? [{ package: name, error: pollError }] : [],
			),
			safetyList,
		}
	}
}
