// What an author's GitHub Actions job may ask for: to list a package, or to take it off.
import { failure } from '@pluxum/domain'
import { isUniqueViolation, type ForumResult } from '@pluxum/sdk'
import { Result } from 'better-result'
import { and, eq, ne } from 'drizzle-orm'

import { HOUR_MS, messageOf, type MarketContext } from './context.ts'
import type { Registered } from './contract.ts'
import { packages, versions } from './database.ts'
import { readActionsToken } from './github.ts'
import { inspectVersion, type Inspection } from './inspect.ts'
import { findVulnerabilities, type Vulnerability } from './osv.ts'
import type { VersionWatcher } from './watch.ts'

/** Read in a build log, so it is English and has no key to translate. */
const refuse = (message: string) => Result.err({ code: 'invalid', message } as const)

export class AuthorListing {
	private readonly ctx: MarketContext
	private readonly watcher: VersionWatcher

	constructor(ctx: MarketContext, watcher: VersionWatcher) {
		this.ctx = ctx
		this.watcher = watcher
	}

	private async callerOf(token: string) {
		const audience = this.ctx.origin()
		if (audience === null) {
			return Result.err({
				code: 'unavailable',
				message: 'This site has no public address',
			} as const)
		}
		try {
			const caller = await readActionsToken(token, audience, this.ctx.remotes.githubKeys)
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

	async register(name: string, token: string): Promise<ForumResult<Registered>> {
		const calling = await this.callerOf(token)
		if (calling.isErr()) return Result.err(calling.error)
		const caller = calling.value

		let inspection: Inspection
		let vulns: readonly Vulnerability[]
		try {
			inspection = await inspectVersion(this.ctx.remotes.registry, this.ctx.remotes.verify, name)
			vulns = await findVulnerabilities(this.ctx.remotes.fetch, name, inspection.row.version)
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

		const [claimedBy] = await this.ctx.db
			.select({ name: packages.name })
			.from(packages)
			.where(
				and(eq(packages.pluginId, pluginId), eq(packages.claimed, true), ne(packages.name, name)),
			)
		if (claimedBy) {
			return refuse(`Plugin ID "${pluginId}" is taken`)
		}

		const [known] = await this.ctx.db.select().from(packages).where(eq(packages.name, name))
		const now = new Date(this.ctx.now())
		if (known) {
			if (known.pluginId !== pluginId) {
				return refuse(`${name} is listed as plugin "${known.pluginId}", not "${pluginId}"`)
			}
			const reactivate = known.status === 'withdrawn'
			const listedCount = reactivate
				? await this.ctx.db.$count(
						versions,
						and(eq(versions.package, name), eq(versions.status, 'listed')),
					)
				: 0
			try {
				await this.ctx.db
					.update(packages)
					.set({
						status: 'active',
						...(reactivate ? { watchFrom: now, claimed: listedCount > 0 } : {}),
					})
					.where(eq(packages.name, name))
			} catch (error) {
				if (!isUniqueViolation(error)) throw error
				return refuse(`Plugin ID "${pluginId}" is taken`)
			}
		} else {
			await this.ctx.db.insert(packages).values({
				name,
				pluginId,
				claimed: false,
				repositoryUrl: row.repositoryUrl,
				repositoryId: row.repositoryId,
				ownerId: row.ownerId,
				registeredAt: now,
				watchFrom: row.publishedAt ?? now,
			})
		}
		const [pkg] = await this.ctx.db.select().from(packages).where(eq(packages.name, name))
		if (!pkg) throw new Error(`Package "${name}" was not stored`)
		const stored = await this.watcher.store(pkg, inspection, vulns)
		await this.ctx.changed()
		return Result.ok({
			package: name,
			id: pluginId,
			version: stored.version,
			status: stored.status,
			findings: stored.findings,
			...(stored.status === 'rejected' && stored.reviewNote !== null
				? { note: stored.reviewNote }
				: {}),
		})
	}

	async withdraw(name: string, token: string) {
		const calling = await this.callerOf(token)
		if (calling.isErr()) return Result.err(calling.error)
		const [row] = await this.ctx.db
			.update(packages)
			.set({ status: 'withdrawn', claimed: false })
			.where(and(eq(packages.name, name), eq(packages.repositoryId, calling.value.id)))
			.returning()
		if (!row) return Result.err(failure('not_found', 'entity.not_found', { entity: 'plugin' }))
		await this.ctx.changed()
		return Result.ok({ ok: true } as const)
	}
}
