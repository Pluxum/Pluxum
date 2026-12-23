import type { Context, Hono } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import semver from 'semver'
import { PluginInstallError } from '../installer/errors.ts'
import { readMarketPlugin, searchMarket } from '../installer/market-catalog.ts'
import type { PluginOriginChange } from '../installer/origin.ts'
import type { PluginSigstoreInfo } from '../installer/review.ts'
import type { PluginAdvisory } from '../installer/safety-list.ts'
import type {
	InstalledPlugin,
	PendingPluginInstall,
	PluginInstallService,
} from '../installer/service.ts'
import { SudoRequiredError } from '../installer/sudo.ts'
import type { PluxumRuntime } from '../lifecycle/container.ts'
import type { DestructiveSqlFinding } from '../migrate/sql-safety.ts'

/** What the admin reads before an install. Host paths stay out of it. */
export interface SerializedPluginReview {
	readonly reviewId: string
	readonly reviewDigest: string
	readonly expiresAt: string
	readonly id: string
	readonly packageName: string
	readonly version: string
	readonly installedVersion: string | null
	readonly title?: Readonly<Record<string, string>>
	readonly category?: string
	readonly engine?: string
	readonly integrity: string | null
	readonly publisher?: string
	readonly publishedAt: string | null
	readonly deprecated?: string
	/** Absent when the package was published without provenance. */
	readonly provenance?: PluginSigstoreInfo
	/** The market reviewed exactly this tarball. */
	readonly marketReviewed: boolean
	/** Signs that someone else made this version than the installed one; confirming needs consent. */
	readonly originChanges: readonly PluginOriginChange[]
	readonly advisories: readonly PluginAdvisory[]
	readonly cooldownBlocked: boolean
	readonly cooldownMs: number
	readonly fileCount: number
	readonly totalBytes: number
	/** Ships code that runs in every visitor's browser. */
	readonly hasBrowserCode: boolean
	readonly capabilities: PendingPluginInstall['review']['capabilities'] | null
	readonly inject: readonly string[]
	readonly optional: readonly string[]
	readonly provides: string | null
	readonly dependencies: Readonly<Record<string, string>>
	readonly hasDestructiveSql: boolean
	readonly migrations: ReadonlyArray<{
		readonly filename: string
		readonly sql: string
		readonly destructiveFindings: readonly DestructiveSqlFinding[]
		/** This database already has it, so it will not run. */
		readonly applied: boolean
	}>
}

export interface SerializedInstalledPlugin {
	readonly packageName: string
	readonly title?: Readonly<Record<string, string>>
	/** Newest first; the kept versions an admin can switch to. */
	readonly versions: ReadonlyArray<{
		readonly version: string
		readonly installedAt: string
		readonly active: boolean
	}>
	/** What the safety list says about the active version, worst first. */
	readonly advisories: readonly PluginAdvisory[]
	/** Stopped because it was recalled as malicious. */
	readonly quarantined: boolean
}

/** An installed plugin the safety list warns about. */
export interface SerializedPluginAlert {
	readonly pluginId: string
	readonly packageName: string
	readonly version: string
	readonly title?: Readonly<Record<string, string>>
	readonly quarantined: boolean
	readonly advisory: PluginAdvisory
}

function serializeReview(pending: PendingPluginInstall): SerializedPluginReview {
	const { review } = pending
	const applied = new Set(pending.appliedMigrations)
	return {
		reviewId: pending.reviewId,
		reviewDigest: pending.reviewDigest,
		expiresAt: pending.expiresAt,
		id: review.id,
		packageName: review.name,
		version: review.version,
		installedVersion: pending.installedVersion,
		title: review.title,
		category: review.category,
		engine: review.engine,
		integrity: pending.integrity,
		publisher: review.publisher,
		publishedAt: review.publishedAt,
		deprecated: pending.deprecated,
		provenance: review.sigstore,
		marketReviewed: review.marketReviewed,
		originChanges: pending.originChanges,
		advisories: pending.advisories,
		cooldownBlocked: review.cooldownBlocked,
		cooldownMs: review.cooldownMs,
		fileCount: review.fileCount,
		totalBytes: review.totalBytes,
		hasBrowserCode: review.hasBrowserCode,
		capabilities: review.capabilities ?? null,
		inject: review.inject,
		optional: review.optional,
		provides: review.provides,
		dependencies: review.dependencies,
		hasDestructiveSql: review.hasDestructiveSql,
		migrations: review.migrations.map((migration) => ({
			filename: migration.filename,
			sql: migration.sql,
			destructiveFindings: migration.destructiveFindings,
			applied: applied.has(migration.filename),
		})),
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function titleOf(plugin: InstalledPlugin): Record<string, string> | undefined {
	const manifest = plugin.versions.find((entry) => entry.active)?.manifest.pluxum
	const title = isRecord(manifest) ? manifest.title : undefined
	if (!isRecord(title)) return undefined
	return Object.fromEntries(
		Object.entries(title).filter(
			(entry): entry is [string, string] => typeof entry[1] === 'string',
		),
	)
}

export function serializeInstalledPlugin(plugin: InstalledPlugin): SerializedInstalledPlugin {
	return {
		packageName: plugin.packageName,
		title: titleOf(plugin),
		versions: plugin.versions.map((entry) => ({
			version: entry.version,
			installedAt: entry.installedAt.toISOString(),
			active: entry.active,
		})),
		advisories: plugin.advisories,
		quarantined: isQuarantined(plugin),
	}
}

export function isQuarantined({ record }: InstalledPlugin): boolean {
	return record.status === 'quarantined'
}

export function sudoRequiredResponse(c: Context): Response {
	return c.json(
		{
			error: {
				code: 'SUDO_REQUIRED',
				message: 'Sudo re-authentication required for this operation',
			},
		},
		403,
	)
}

async function readSafety(installer: PluginInstallService) {
	const [list, installed] = await Promise.all([
		installer.getSafetyStatus(),
		installer.listInstalled(),
	])
	return {
		list,
		alerts: installed.flatMap((plugin): SerializedPluginAlert[] =>
			plugin.advisories.map((advisory) => ({
				pluginId: plugin.record.id,
				packageName: plugin.packageName,
				version: plugin.record.version,
				title: titleOf(plugin),
				quarantined: isQuarantined(plugin),
				advisory,
			})),
		),
	}
}

/** The active version of each package from npm. */
async function installedVersions(
	installer: PluginInstallService,
): Promise<ReadonlyMap<string, string>> {
	const installed = await installer.listInstalled()
	return new Map(installed.map((plugin) => [plugin.packageName, plugin.record.version]))
}

/** A market entry with what this host has of it already. */
function withInstalled<T extends Readonly<{ package: string; version: string }>>(
	entry: T,
	installed: ReadonlyMap<string, string>,
) {
	const installedVersion = installed.get(entry.package) ?? null
	return {
		...entry,
		installedVersion,
		/** An older version is installed; npm may also have given this host a newer one. */
		upgrade: installedVersion !== null && semver.gt(entry.version, installedVersion, true),
	}
}

function notFound(c: Context, message: string): Response {
	return c.json({ error: { code: 'not_found', message } }, 404)
}

function badRequest(c: Context, message: string): Response {
	return c.json({ error: { code: 'bad_request', message } }, 400)
}

async function readBody(c: Context): Promise<Record<string, unknown> | null> {
	try {
		const body: unknown = await c.req.json()
		return isRecord(body) ? body : null
	} catch {
		return null
	}
}

export interface PluginInstallRoutesOptions {
	readonly adminBase: string
	readonly runtime: PluxumRuntime
	readonly installer: PluginInstallService | undefined
	readonly actorOf: (request: Request) => string | null
	readonly sessionOf: (request: Request) => Promise<string | null>
	/** Origin of the plugin market whose catalogue admins may search. */
	readonly marketUrl: string | undefined
}

/**
 * Install, upgrade, rollback and uninstall. Every route sits behind the admin guard; the ones that
 * change the host also need a live sudo grant, which the install service checks itself.
 */
export function mountPluginInstallRoutes(app: Hono, options: PluginInstallRoutesOptions): void {
	const { adminBase, runtime, actorOf, sessionOf } = options
	// Not below `/plugins`, where a plugin called "reviews" would share the path.
	const reviewsBase = `${adminBase}/plugin-reviews`

	const handle =
		(run: (c: Context, installer: PluginInstallService) => Promise<Response>) =>
		async (c: Context): Promise<Response> => {
			if (!options.installer) {
				return c.json(
					{
						error: {
							code: 'not_implemented',
							message: 'Plugin installation is not available on this host',
						},
					},
					501,
				)
			}
			try {
				return await run(c, options.installer)
			} catch (error) {
				if (error instanceof SudoRequiredError) return sudoRequiredResponse(c)
				if (error instanceof PluginInstallError) {
					return c.json(
						{ error: { code: error.code, message: error.message, details: error.details } },
						// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- all codes map to 4xx/502
						error.status as ContentfulStatusCode,
					)
				}
				runtime.getLogger().error({ path: c.req.path, error }, 'Plugin management request failed')
				const message = error instanceof Error ? error.message : String(error)
				return c.json({ error: { code: 'plugin_change_failed', message } }, 500)
			}
		}

	app.post(
		reviewsBase,
		handle(async (c, installer) => {
			const body = await readBody(c)
			const name = typeof body?.name === 'string' ? body.name.trim() : ''
			const version = body?.version ?? undefined
			if (name === '' || (version !== undefined && typeof version !== 'string')) {
				return badRequest(c, 'Body must be { name: string, version?: string }')
			}
			const { reviewId } = await installer.stageFromNpm({
				name,
				version: version?.trim() || undefined,
			})
			return c.json(serializeReview(await installer.getPendingInstall(reviewId)), 201)
		}),
	)

	app.get(
		`${reviewsBase}/:reviewId`,
		handle(async (c, installer) =>
			c.json(serializeReview(await installer.getPendingInstall(c.req.param('reviewId') ?? ''))),
		),
	)

	app.delete(
		`${reviewsBase}/:reviewId`,
		handle(async (c, installer) => {
			await installer.discardReview(c.req.param('reviewId') ?? '')
			return c.json({ ok: true })
		}),
	)

	app.post(
		`${reviewsBase}/:reviewId/confirm`,
		handle(async (c, installer) => {
			const body = await readBody(c)
			if (typeof body?.reviewDigest !== 'string') {
				return badRequest(c, 'Body must contain the "reviewDigest" of the review')
			}
			const result = await installer.confirmInstall({
				reviewId: c.req.param('reviewId') ?? '',
				reviewDigest: body.reviewDigest,
				sessionId: (await sessionOf(c.req.raw)) ?? '',
				actorId: actorOf(c.req.raw),
				overrideCooldown: body.overrideCooldown === true,
				acknowledgeDestructiveSql: body.acknowledgeDestructiveSql === true,
				acknowledgeOriginChange: body.acknowledgeOriginChange === true,
			})
			return c.json({
				ok: true,
				action: result.action,
				pluginId: result.plugin.id,
				version: result.plugin.version,
				previousVersion: result.previousVersion,
				epoch: runtime.getEpoch(),
			})
		}),
	)

	const marketBase = `${adminBase}/plugin-market`

	app.get(
		marketBase,
		handle(async (c, installer) => {
			if (options.marketUrl === undefined) return notFound(c, 'No plugin market is set')
			const page = Number(c.req.query('page') ?? '1')
			const [found, installed] = await Promise.all([
				searchMarket(options.marketUrl, {
					q: (c.req.query('q') ?? '').slice(0, 100),
					page: Number.isSafeInteger(page) && page > 0 ? page : 1,
				}),
				installedVersions(installer),
			])
			return c.json({
				...found,
				items: found.items.map((item) => withInstalled(item, installed)),
			})
		}),
	)

	app.get(
		`${marketBase}/:id`,
		handle(async (c, installer) => {
			if (options.marketUrl === undefined) return notFound(c, 'No plugin market is set')
			const [plugin, installed] = await Promise.all([
				readMarketPlugin(options.marketUrl, c.req.param('id') ?? ''),
				installedVersions(installer),
			])
			if (plugin === null) return notFound(c, 'The market does not list this plugin')
			return c.json(withInstalled(plugin, installed))
		}),
	)

	const safetyBase = `${adminBase}/plugin-safety`

	app.get(
		safetyBase,
		handle(async (c, installer) => c.json(await readSafety(installer))),
	)

	app.put(
		safetyBase,
		handle(async (c, installer) => {
			const body = await readBody(c)
			if (typeof body?.autoDisable !== 'boolean') {
				return badRequest(c, 'Body must be { autoDisable: boolean }')
			}
			await installer.setAutoDisable({
				enabled: body.autoDisable,
				sessionId: (await sessionOf(c.req.raw)) ?? '',
				actorId: actorOf(c.req.raw),
			})
			return c.json(await readSafety(installer))
		}),
	)

	app.post(
		`${safetyBase}/check`,
		handle(async (c, installer) => {
			await installer.checkSafety()
			return c.json(await readSafety(installer))
		}),
	)

	app.post(
		`${adminBase}/plugins/:id/rollback`,
		handle(async (c, installer) => {
			const body = await readBody(c)
			if (typeof body?.version !== 'string') {
				return badRequest(c, 'Body must be { version: string }')
			}
			const result = await installer.rollback({
				pluginId: c.req.param('id') ?? '',
				targetVersion: body.version,
				sessionId: (await sessionOf(c.req.raw)) ?? '',
				actorId: actorOf(c.req.raw),
			})
			return c.json({
				ok: true,
				pluginId: result.plugin.id,
				version: result.plugin.version,
				previousVersion: result.previousVersion,
				epoch: runtime.getEpoch(),
			})
		}),
	)

	app.delete(
		`${adminBase}/plugins/:id`,
		handle(async (c, installer) => {
			const result = await installer.uninstall({
				pluginId: c.req.param('id') ?? '',
				sessionId: (await sessionOf(c.req.raw)) ?? '',
				actorId: actorOf(c.req.raw),
			})
			return c.json({ ok: true, pluginId: result.pluginId, epoch: runtime.getEpoch() })
		}),
	)
}
