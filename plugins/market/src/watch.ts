// Checks versions on npm and OSV: when an author lists a package, and again on every poll.
import { and, asc, eq, isNull, lt, sql } from 'drizzle-orm'
import { z } from 'zod'

import { byVersion } from './catalog.ts'
import {
	DAY_MS,
	HOUR_MS,
	messageOf,
	type MarketContext,
	type PackageRow,
	type VersionRow,
} from './context.ts'
import type { Finding } from './contract.ts'
import { advisories, packages, readmes, versions } from './database.ts'
import { inspectVersion, reasonsToHold, type Inspection } from './inspect.ts'
import { findVulnerabilities, type Vulnerability } from './osv.ts'
import { NO_README } from './readme.ts'
import { REASON_MAX, type VersionStatus } from './shared.ts'

const PACKUMENT_BYTES = 16 * 1024 * 1024
/** Work of one poll. What is left over waits for the next one. */
const PACKAGES_PER_POLL = 100
const VERSIONS_PER_PACKAGE = 5
const VULN_CHECKS_PER_POLL = 50
const READMES_PER_POLL = 20

const Packument = z.object({
	versions: z
		.record(
			z.string(),
			z.object({ deprecated: z.union([z.string(), z.boolean()]).optional() }).loose(),
		)
		.default({}),
	time: z.record(z.string(), z.unknown()).default({}),
})

const isVersion = (row: Readonly<{ package: string; version: string }>) =>
	and(eq(versions.package, row.package), eq(versions.version, row.version))

/** Where a version stands after npm lost it for a while and has it again. */
function statusOnReturn(row: VersionRow): VersionStatus {
	const open = row.reviewed
		? row.findings.filter(
				({ code, detail }) => code === 'vulnerability' && !row.acceptedVulns.includes(detail ?? ''),
			)
		: row.findings
	return open.length > 0 ? 'held' : 'listed'
}

function statusOnNpm(row: VersionRow, published: boolean): VersionStatus {
	if (published) return row.status === 'gone' ? statusOnReturn(row) : row.status
	return row.status === 'listed' || row.status === 'held' ? 'gone' : row.status
}

export class VersionWatcher {
	private readonly ctx: MarketContext

	constructor(ctx: MarketContext) {
		this.ctx = ctx
	}

	/** Keeps a checked version, listing it when nothing needs a person. A known one stays as it is. */
	async store(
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
		const now = new Date(this.ctx.now())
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
		if (row) {
			if (!refusal) await this.keepReadme(row, inspection)
			return row
		}
		const [other] = await this.ctx.db.select().from(versions).where(isVersion(inspection.row))
		if (!other) throw new Error(`Version ${pkg.name}@${inspection.row.version} was not stored`)
		return other
	}

	private async keepReadme(
		{ package: name, version }: Pick<VersionRow, 'package' | 'version'>,
		{ readme }: Pick<Inspection, 'readme'>,
	): Promise<void> {
		await this.ctx.db
			.insert(readmes)
			.values({ package: name, version, ...readme })
			.onConflictDoNothing()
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
				.set({ ...update, polledAt: new Date(this.ctx.now()) })
				.where(eq(packages.name, pkg.name))
		}
		await this.recheckVulnerabilities()
		await this.readMissingReadmes()
		await this.ctx.changed()
	}

	/** Checks what is new since the last poll; the ETag to send next time, `null` to ask in full. */
	private async pollPackage(pkg: PackageRow): Promise<string | null> {
		const url = new URL(pkg.name.replace('/', '%2f'), this.ctx.remotes.registryUrl)
		const response = await this.ctx.remotes.fetch(url.href, {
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
			const status = statusOnNpm(row, published !== undefined)
			if (status === row.status && (!published || deprecated === row.deprecated)) continue
			// oxlint-disable-next-line no-await-in-loop -- rarely more than one
			await this.ctx.db
				.update(versions)
				.set({ status, ...(published ? { deprecated } : {}) })
				// A reviewer may have decided in the meantime; their word stands.
				.where(and(isVersion(row), eq(versions.status, row.status)))
		}

		const seen = new Set(known.map((row) => row.version))
		const publishedAt = (version: string) => Date.parse(String(packument.time[version]))
		const fresh = Object.keys(packument.versions)
			.filter((version) => !seen.has(version) && publishedAt(version) > pkg.watchFrom.getTime())
			.toSorted((a, b) => publishedAt(a) - publishedAt(b))
		for (const version of fresh.slice(0, VERSIONS_PER_PACKAGE)) {
			// oxlint-disable-next-line no-await-in-loop -- each is compared with the ones before it
			const inspection = await inspectVersion(
				this.ctx.remotes.registry,
				this.ctx.remotes.verify,
				pkg.name,
				version,
			)
			// oxlint-disable-next-line no-await-in-loop -- as above
			const vulns = await findVulnerabilities(this.ctx.remotes.fetch, pkg.name, version)
			// oxlint-disable-next-line no-await-in-loop -- as above
			await this.store(pkg, inspection, vulns)
		}
		return fresh.length > VERSIONS_PER_PACKAGE ? null : response.headers.get('etag')
	}

	/** Versions listed before READMEs were kept, or whose README could not be stored. */
	private async readMissingReadmes(): Promise<void> {
		const due = await this.ctx.db
			.select({
				package: versions.package,
				version: versions.version,
				integrity: versions.integrity,
			})
			.from(versions)
			.leftJoin(
				readmes,
				and(eq(readmes.package, versions.package), eq(readmes.version, versions.version)),
			)
			.where(and(eq(versions.status, 'listed'), isNull(readmes.package)))
			.orderBy(asc(versions.checkedAt))
			.limit(READMES_PER_POLL)
		let consecutiveFailures = 0
		for (const row of due) {
			try {
				// oxlint-disable-next-line no-await-in-loop -- one request at a time is polite to npm
				const inspection = await inspectVersion(
					this.ctx.remotes.registry,
					this.ctx.remotes.verify,
					row.package,
					row.version,
				)
				if (inspection.refusal !== null) {
					// Do not poison `readmes` with `NO_README` when inspection refused; back off this row.
					this.ctx.log.warn('Refused while backfilling README; backing off', {
						...row,
						refusal: inspection.refusal,
					})
					// oxlint-disable-next-line no-await-in-loop -- backoff write for the failing row
					await this.ctx.db
						.update(versions)
						.set({ checkedAt: new Date(this.ctx.now()) })
						.where(isVersion(row))
					continue
				}
				consecutiveFailures = 0
				// Only what was checked when it was listed may speak for it.
				const same = inspection.row.integrity === row.integrity
				// oxlint-disable-next-line no-await-in-loop -- as above
				await this.keepReadme(row, same ? inspection : { readme: NO_README })
			} catch (error) {
				consecutiveFailures += 1
				// npm or sigstore is away; move this row to the back so one package cannot starve the rest.
				this.ctx.log.warn('Could not read a README; backing off', { ...row, error })
				// oxlint-disable-next-line no-await-in-loop -- backoff write for the failing row
				await this.ctx.db
					.update(versions)
					.set({ checkedAt: new Date(this.ctx.now()) })
					.where(isVersion(row))
				if (consecutiveFailures >= 3) return
			}
		}
	}

	/** A listed version OSV has news about is taken off until a reviewer has looked at it. */
	private async recheckVulnerabilities(): Promise<void> {
		const due = await this.ctx.db
			.select()
			.from(versions)
			.where(
				and(
					eq(versions.status, 'listed'),
					lt(versions.vulnsCheckedAt, new Date(this.ctx.now() - DAY_MS)),
				),
			)
			.orderBy(asc(versions.vulnsCheckedAt))
			.limit(VULN_CHECKS_PER_POLL)
		let consecutiveFailures = 0
		for (const row of due) {
			try {
				// oxlint-disable-next-line no-await-in-loop -- one request at a time
				const vulns = await findVulnerabilities(this.ctx.remotes.fetch, row.package, row.version)
				consecutiveFailures = 0
				const news = vulns.filter(({ id }) => !row.acceptedVulns.includes(id))
				// oxlint-disable-next-line no-await-in-loop -- as above
				await this.blockMalware(row.package, row.version, news)
				// oxlint-disable-next-line no-await-in-loop -- as above
				await this.ctx.db
					.update(versions)
					.set({
						vulnsCheckedAt: new Date(this.ctx.now()),
						...(news.length > 0
							? {
									status: 'held' as const,
									findings: news.map(({ id }): Finding => ({ code: 'vulnerability', detail: id })),
								}
							: {}),
					})
					.where(and(isVersion(row), eq(versions.status, 'listed')))
			} catch (error) {
				consecutiveFailures += 1
				this.ctx.log.warn('Could not ask OSV for version; backing off', {
					package: row.package,
					version: row.version,
					error,
				})
				// Move this version out of the head of the queue so it cannot block later versions.
				// oxlint-disable-next-line no-await-in-loop -- backoff write for the failing row
				await this.ctx.db
					.update(versions)
					.set({ vulnsCheckedAt: new Date(this.ctx.now() - DAY_MS + HOUR_MS) })
					.where(and(isVersion(row), eq(versions.status, 'listed')))
				if (consecutiveFailures >= 3) return
			}
		}
	}
}
