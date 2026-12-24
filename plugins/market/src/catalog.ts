// The public catalogue: which versions people see, and what the recalls say about them.
import { failure } from '@pluxum/domain'
import type { ForumResult } from '@pluxum/sdk'
import { Result } from 'better-result'
import { and, asc, eq, isNull } from 'drizzle-orm'
import semver from 'semver'

import { iso, type MarketContext, type PackageRow, type VersionRow } from './context.ts'
import type { Advisory, Catalog, CatalogEntry, PluginDetail, PluginReadme } from './contract.ts'
import { advisories, packages, readmes, versions } from './database.ts'
import { README_MAX, renderReadme } from './readme.ts'
import { ADVISORY_LEVELS, PAGE_SIZE, type AdvisoryLevel } from './shared.ts'

const severity = (level: AdvisoryLevel) => ADVISORY_LEVELS.indexOf(level)
const stopsInstall = (level: AdvisoryLevel | null) => level === 'blocked' || level === 'malicious'

export function toAdvisory(row: typeof advisories.$inferSelect): Advisory {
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

const affects = (recall: Advisory, version: string) =>
	semver.satisfies(version, recall.versions, { includePrerelease: true })

function worstOf(recalls: readonly Advisory[], version: string): AdvisoryLevel | null {
	return recalls
		.filter((recall) => affects(recall, version))
		.map((recall) => recall.level)
		.reduce<AdvisoryLevel | null>(
			(worst, level) => (worst === null || severity(level) > severity(worst) ? level : worst),
			null,
		)
}

/** Newest first; releases before pre-releases, which nobody gets unless there is nothing else. */
export function byVersion(a: VersionRow, b: VersionRow): number {
	const early = Number(semver.prerelease(a.version) !== null)
	const otherEarly = Number(semver.prerelease(b.version) !== null)
	return early - otherEarly || semver.rcompare(a.version, b.version)
}

export function byPackage<T extends Readonly<{ package: string }>>(
	items: readonly T[],
): Map<string, T[]> {
	const groups = new Map<string, T[]>()
	for (const item of items) {
		const group = groups.get(item.package)
		if (group) group.push(item)
		else groups.set(item.package, [item])
	}
	return groups
}

export interface ListedPlugin {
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

/** Recalls in force, oldest first. */
export async function activeRecalls(ctx: MarketContext): Promise<Advisory[]> {
	const rows = await ctx.db
		.select()
		.from(advisories)
		.where(isNull(advisories.withdrawnAt))
		.orderBy(asc(advisories.number))
	return rows.map(toAdvisory)
}

export class MarketCatalog {
	private readonly ctx: MarketContext
	/** Kept in memory until something changes. */
	private loaded: Promise<readonly ListedPlugin[]> | undefined
	/** Rendered READMEs by plugin ID, as long as `loaded` lasts. */
	private rendered = new Map<string, PluginReadme>()

	constructor(ctx: MarketContext) {
		this.ctx = ctx
	}

	/** Has the next visit read the database again. */
	forget(): void {
		this.loaded = undefined
		this.rendered = new Map()
	}

	private listed(): Promise<readonly ListedPlugin[]> {
		if (this.loaded) return this.loaded
		const loading = this.load()
		this.loaded = loading
		loading.catch(() => {
			if (this.loaded === loading) this.loaded = undefined
		})
		return loading
	}

	private async load(): Promise<readonly ListedPlugin[]> {
		const [pkgs, rows, recalls] = await Promise.all([
			this.ctx.db.select().from(packages).where(eq(packages.status, 'active')),
			this.ctx.db.select().from(versions).where(eq(versions.status, 'listed')),
			activeRecalls(this.ctx),
		])
		const rowsOf = byPackage(rows)
		const recallsOf = byPackage(recalls)
		return pkgs
			.flatMap((pkg) => listPlugin(pkg, rowsOf.get(pkg.name) ?? [], recallsOf.get(pkg.name) ?? []))
			.toSorted((a, b) =>
				(b.entry.publishedAt ?? '').localeCompare(a.entry.publishedAt ?? '', 'en'),
			)
	}

	async find(id: string): Promise<ListedPlugin | undefined> {
		return (await this.listed()).find(({ entry }) => entry.id === id)
	}

	/** What the catalogue shows of each listed package, by package name. */
	async shown(): Promise<ReadonlyMap<string, Readonly<{ id: string; version: string }>>> {
		return new Map(
			(await this.listed()).map(({ entry: { id, version, ...entry } }) => [
				entry.package,
				{ id, version },
			]),
		)
	}

	async search(query: string, page: number): Promise<Catalog> {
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

	async readme(id: string): Promise<ForumResult<PluginReadme>> {
		const { rendered } = this
		const known = rendered.get(id)
		if (known) return Result.ok(known)
		const plugin = await this.find(id)
		if (!plugin) return Result.err(failure('not_found', 'entity.not_found', { entity: 'plugin' }))
		const { entry } = plugin
		const [row] = await this.ctx.db
			.select()
			.from(readmes)
			.where(and(eq(readmes.package, entry.package), eq(readmes.version, entry.version)))
		const readme: PluginReadme = {
			html: row ? renderReadme(row, entry.repositoryUrl) : null,
			truncated: row !== undefined && row.source.length > README_MAX,
		}
		rendered.set(id, readme)
		return Result.ok(readme)
	}

	async detail(id: string): Promise<ForumResult<PluginDetail>> {
		const plugin = await this.find(id)
		if (!plugin) return Result.err(failure('not_found', 'entity.not_found', { entity: 'plugin' }))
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
			advisories: recalls
				.map((recall) => ({ ...recall, affectsCurrent: affects(recall, current.version) }))
				.toSorted(
					(a, b) =>
						Number(b.affectsCurrent) - Number(a.affectsCurrent) ||
						severity(b.level) - severity(a.level),
				),
		})
	}
}
