import { createHash, timingSafeEqual } from 'node:crypto'
import { relative, resolve } from 'node:path'
import type { AuditLogEntry, AuditLogStore } from '../audit/store.ts'
import { PluginInstallError } from './errors.ts'
import { originOf } from './origin.ts'
import type {
	PluginRegistryStore,
	StoredPluginRecord,
	StoredPluginVersionRecord,
} from './registry-store.ts'
import {
	buildPluginInstallReview,
	type BuildPluginInstallReviewOptions,
	type PluginInstallReview,
} from './review.ts'
import type { SudoManager } from './sudo.ts'

export { PluginInstallError, type PluginInstallErrorCode } from './errors.ts'

export const DEFAULT_RESTART_SUGGESTED_THRESHOLD = 10

const SUPPORTED_SRI_LENGTHS: Readonly<Record<string, number>> = {
	sha256: 32,
	sha384: 48,
	sha512: 64,
}

const SRI_TOKEN_RE = /^(sha256|sha384|sha512)-([A-Za-z0-9+/]+=*)$/

/**
 * Verifies a buffer against a standard SRI integrity string (`sha256-...`,
 * `sha384-...`, or `sha512-...`) using constant-time digest comparison.
 * Returns `false` for mismatches, malformed strings, or unsupported algorithms.
 */
export function verifyIntegrityDigest(buffer: Uint8Array, expectedIntegrity: string): boolean {
	const trimmed = expectedIntegrity.trim()
	const match = SRI_TOKEN_RE.exec(trimmed)
	if (!match) return false

	const algorithm = match[1]
	const encodedDigest = match[2]
	if (!algorithm || !encodedDigest) return false

	const expectedLength = SUPPORTED_SRI_LENGTHS[algorithm]
	if (expectedLength === undefined) return false

	const expectedBytes = Buffer.from(encodedDigest, 'base64')
	if (expectedBytes.length !== expectedLength) return false
	if (expectedBytes.toString('base64') !== encodedDigest) return false

	const actualBytes = createHash(algorithm).update(buffer).digest()
	if (actualBytes.length !== expectedBytes.length) return false

	return timingSafeEqual(actualBytes, expectedBytes)
}

export interface PluginInstallerEngineOptions {
	readonly registryStore: PluginRegistryStore
	readonly sudo: SudoManager
	readonly auditLog: AuditLogStore
	readonly restartThreshold?: number
	readonly now?: () => number
}

export interface StageReviewInput extends BuildPluginInstallReviewOptions {
	readonly stagedDir: string
	readonly source?: string
	readonly archiveBuffer?: Uint8Array
	readonly expectedIntegrity?: string
}

export interface StagedPluginReview {
	readonly reviewId: string
	readonly reviewDigest: string
	readonly source: string
	readonly integrity: string | null
	readonly review: PluginInstallReview
	readonly stagedAt: string
}

export interface InstallLifecycleContext {
	readonly pluginId: string
	readonly version: string
	readonly previousVersion: string | null
	readonly pluginDir: string
	readonly entryPath: string
	readonly source: string
	readonly review: PluginInstallReview
}

export interface ConfirmInstallInput {
	readonly sessionId: string
	readonly actorId?: string | null
	readonly reviewId?: string
	readonly stagedReview?: StagedPluginReview
	readonly expectedReviewDigest?: string
	readonly archiveBuffer?: Uint8Array
	readonly expectedIntegrity?: string
	readonly overrideCooldown?: boolean
	readonly acknowledgeDestructiveSql?: boolean
	/** Only goes to the audit log; whether the origin changed is for the caller to check. */
	readonly acknowledgeOriginChange?: boolean
	readonly enabled?: boolean
	/**
	 * Moves the checked files to where the plugin will live and returns that directory. The files are
	 * checked again there before `runMigrations` and `activateModule`.
	 */
	readonly promoteFiles?: (context: InstallLifecycleContext) => Promise<string>
	readonly runMigrations?: (context: InstallLifecycleContext) => Promise<void> | void
	readonly activateModule?: (context: InstallLifecycleContext) => Promise<void> | void
	readonly now?: number
}

export interface ConfirmInstallResult {
	readonly action: 'plugin.install' | 'plugin.upgrade'
	readonly plugin: StoredPluginRecord
	readonly version: StoredPluginVersionRecord
	readonly previousVersion: string | null
	readonly auditEntry: AuditLogEntry
	readonly reloadCount: number
	readonly restartSuggested: boolean
}

export interface RollbackLifecycleContext {
	readonly pluginId: string
	readonly targetVersion: string
	readonly previousVersion: string | null
	readonly versionRecord: StoredPluginVersionRecord
}

export interface RollbackVersionInput {
	readonly sessionId: string
	readonly actorId?: string | null
	readonly pluginId: string
	readonly targetVersion: string
	readonly activateVersion?: (context: RollbackLifecycleContext) => Promise<void> | void
	readonly now?: number
}

export interface RollbackVersionResult {
	readonly plugin: StoredPluginRecord
	readonly version: StoredPluginVersionRecord
	readonly previousVersion: string | null
	readonly auditEntry: AuditLogEntry
	readonly reloadCount: number
	readonly restartSuggested: boolean
}

export interface UninstallLifecycleContext {
	readonly pluginId: string
	readonly version: string
	readonly plugin: StoredPluginRecord
}

export interface UninstallPluginInput {
	readonly sessionId: string
	readonly actorId?: string | null
	readonly pluginId: string
	readonly deactivateModule?: (context: UninstallLifecycleContext) => Promise<void> | void
	readonly now?: number
}

export interface UninstallPluginResult {
	readonly pluginId: string
	readonly previousVersion: string
	readonly deleted: boolean
	readonly auditEntry: AuditLogEntry
	readonly reloadCount: number
	readonly restartSuggested: boolean
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function canonicalizeValue(value: unknown): unknown {
	if (Array.isArray(value)) {
		return value.map(canonicalizeValue)
	}
	if (isPlainObject(value)) {
		const sorted: Record<string, unknown> = {}
		for (const key of Object.keys(value).toSorted()) {
			const entry = value[key]
			if (entry !== undefined) {
				sorted[key] = canonicalizeValue(entry)
			}
		}
		return sorted
	}
	return value
}

function computeReviewDigest(
	review: PluginInstallReview,
	source: string,
	integrity: string | null,
): string {
	const payload = canonicalizeValue({
		pluginDir: review.pluginDir,
		id: review.id,
		name: review.name,
		version: review.version,
		source,
		integrity,
		capabilities: review.capabilities ?? null,
		inject: review.inject,
		optional: review.optional,
		provides: review.provides,
		dependencies: review.dependencies,
		peerDependencies: review.peerDependencies,
		fileCount: review.fileCount,
		totalBytes: review.totalBytes,
		contentDigest: review.contentDigest,
		migrations: review.migrations.map((migration) => ({
			filename: migration.filename,
			sha256: migration.sha256,
			destructiveFindings: migration.destructiveFindings,
		})),
		hasDestructiveSql: review.hasDestructiveSql,
		publishedAt: review.publishedAt,
		cooldownMs: review.cooldownMs,
		cooldownBlocked: review.cooldownBlocked,
		symlinkViolations: review.symlinkViolations,
	})
	return createHash('sha256').update(JSON.stringify(payload)).digest('hex')
}

function computeSha256Sri(buffer: Uint8Array): string {
	return `sha256-${createHash('sha256').update(buffer).digest('base64')}`
}

function toManifestRecord(manifest: unknown): Record<string, unknown> {
	const parsed: unknown = JSON.parse(JSON.stringify(manifest))
	return isPlainObject(parsed) ? parsed : {}
}

/**
 * Orchestrates the §11 plugin installation lifecycle:
 * static review staging (no JS execution), sudo-gated confirmation with
 * symlink/cooldown/destructive-SQL checks, strict migrate-before-activate
 * ordering, version retention for rollback, reload counting, and audit logging.
 */
export class PluginInstallerEngine {
	readonly #registryStore: PluginRegistryStore
	readonly #sudo: SudoManager
	readonly #auditLog: AuditLogStore
	readonly #restartThreshold: number
	readonly #now: () => number
	readonly #stagedReviews = new Map<string, StagedPluginReview>()
	#reloadCount = 0

	constructor(options: PluginInstallerEngineOptions) {
		const restartThreshold = options.restartThreshold ?? DEFAULT_RESTART_SUGGESTED_THRESHOLD
		if (!Number.isFinite(restartThreshold) || restartThreshold <= 0) {
			throw new RangeError(
				`PluginInstallerEngine restartThreshold must be positive, got ${restartThreshold}`,
			)
		}
		this.#registryStore = options.registryStore
		this.#sudo = options.sudo
		this.#auditLog = options.auditLog
		this.#restartThreshold = Math.trunc(restartThreshold)
		this.#now = options.now ?? (() => Date.now())
	}

	/**
	 * Performs optional SRI verification and static install review without
	 * importing or executing any plugin JavaScript.
	 */
	async stageReview(input: StageReviewInput): Promise<StagedPluginReview> {
		let integrity: string | null = null
		if (input.expectedIntegrity !== undefined) {
			if (!input.archiveBuffer) {
				throw new PluginInstallError(
					'INTEGRITY_MISMATCH',
					'Archive buffer is required to verify expected integrity digest',
					{ expectedIntegrity: input.expectedIntegrity },
				)
			}
			if (!verifyIntegrityDigest(input.archiveBuffer, input.expectedIntegrity)) {
				throw new PluginInstallError(
					'INTEGRITY_MISMATCH',
					'Plugin archive integrity verification failed',
					{ expectedIntegrity: input.expectedIntegrity },
				)
			}
			integrity = input.expectedIntegrity.trim()
		} else if (input.archiveBuffer) {
			integrity = computeSha256Sri(input.archiveBuffer)
		}

		const nowMs = input.now instanceof Date ? input.now.getTime() : (input.now ?? this.#now())

		const review = await buildPluginInstallReview(input.stagedDir, {
			publishedAt: input.publishedAt,
			now: nowMs,
			cooldownMs: input.cooldownMs,
			publisher: input.publisher,
			sigstore: input.sigstore,
			marketReviewed: input.marketReviewed,
			changelog: input.changelog,
		})

		const source = input.source ?? 'local'
		const reviewDigest = computeReviewDigest(review, source, integrity)
		const reviewId = `rev_${reviewDigest.slice(0, 24)}`

		const staged: StagedPluginReview = {
			reviewId,
			reviewDigest,
			source,
			integrity,
			review,
			stagedAt: new Date(nowMs).toISOString(),
		}
		this.#stagedReviews.set(reviewId, staged)
		return staged
	}

	getStagedReview(reviewId: string): StagedPluginReview | undefined {
		return this.#stagedReviews.get(reviewId)
	}

	/** Forgets a staged review, so it can no longer be confirmed. */
	discardReview(reviewId: string): void {
		this.#stagedReviews.delete(reviewId)
	}

	/**
	 * Confirms and applies a staged plugin review.
	 * Enforces sudo, symlink rejection, cooldown window, destructive SQL
	 * acknowledgement, and strict `runMigrations` before `activateModule`.
	 */
	async confirmInstall(input: ConfirmInstallInput): Promise<ConfirmInstallResult> {
		const nowMs = input.now ?? this.#now()
		this.#sudo.require(input.sessionId, nowMs)

		const staged = this.#resolveStagedReview(input)

		if (input.expectedIntegrity !== undefined) {
			const integrityOk = input.archiveBuffer
				? verifyIntegrityDigest(input.archiveBuffer, input.expectedIntegrity)
				: staged.integrity === input.expectedIntegrity.trim()
			if (!integrityOk) {
				throw new PluginInstallError(
					'INTEGRITY_MISMATCH',
					`Plugin "${staged.review.id}" integrity digest mismatch`,
					{ pluginId: staged.review.id, expectedIntegrity: input.expectedIntegrity },
				)
			}
		}

		const { review } = staged

		if (review.symlinkViolations.length > 0) {
			throw new PluginInstallError(
				'SYMLINK_VIOLATION',
				`Plugin "${review.id}" contains forbidden symlink, hardlink, or special-file entries`,
				{ pluginId: review.id, violations: review.symlinkViolations },
			)
		}

		if (review.cooldownBlocked && !input.overrideCooldown) {
			throw new PluginInstallError(
				'COOLDOWN_BLOCKED',
				`Plugin "${review.id}@${review.version}" is within the release cooldown period`,
				{
					pluginId: review.id,
					version: review.version,
					publishedAt: review.publishedAt,
					cooldownMs: review.cooldownMs,
				},
			)
		}

		if (review.hasDestructiveSql && !input.acknowledgeDestructiveSql) {
			throw new PluginInstallError(
				'DESTRUCTIVE_SQL_UNCONFIRMED',
				`Plugin "${review.id}@${review.version}" contains destructive SQL migrations that require explicit acknowledgement`,
				{
					pluginId: review.id,
					version: review.version,
					migrations: review.migrations
						.filter((migration) => migration.destructiveFindings.length > 0)
						.map((migration) => ({
							filename: migration.filename,
							findings: migration.destructiveFindings,
						})),
				},
			)
		}

		const existingPlugin = await this.#registryStore.getPlugin(review.id)
		const isUpgrade = existingPlugin !== null
		const previousVersion = existingPlugin?.version ?? null

		let lifecycleContext: InstallLifecycleContext = {
			pluginId: review.id,
			version: review.version,
			previousVersion,
			pluginDir: review.pluginDir,
			entryPath: review.entryPath,
			source: staged.source,
			review,
		}

		if (input.promoteFiles) {
			await this.#reverifyFiles(review.pluginDir, staged)
			const pluginDir = resolve(await input.promoteFiles(lifecycleContext))
			lifecycleContext = {
				...lifecycleContext,
				pluginDir,
				entryPath: resolve(pluginDir, relative(review.pluginDir, review.entryPath)),
			}
		}

		// §11 invariant: schema migrations MUST complete before loading/activating JS.
		// The staged files are re-audited right before each step so that a directory swapped
		// after review (TOCTOU) is never migrated or imported.
		if (input.runMigrations) {
			await this.#reverifyFiles(lifecycleContext.pluginDir, staged)
			await input.runMigrations(lifecycleContext)
		}

		if (input.activateModule) {
			await this.#reverifyFiles(lifecycleContext.pluginDir, staged)
			await input.activateModule(lifecycleContext)
		}

		const installedAt = new Date(nowMs)
		// The plugin row goes first: `plugin_versions.plugin_id` references `plugins.id`.
		const pluginRecord = await this.#registryStore.upsertPlugin({
			id: review.id,
			version: review.version,
			source: staged.source,
			enabled: input.enabled ?? existingPlugin?.enabled ?? true,
			status: 'active',
			error: null,
			updatedAt: installedAt,
		})

		const versionRecord = await this.#registryStore.recordVersion({
			pluginId: review.id,
			version: review.version,
			integrity: staged.integrity,
			manifest: toManifestRecord(review.manifest),
			origin: originOf(review),
			installedAt,
			active: true,
		})

		if (isUpgrade && existingPlugin.status === 'active') {
			this.#reloadCount += 1
		}

		const action = isUpgrade ? 'plugin.upgrade' : 'plugin.install'
		const auditEntry = await this.#auditLog.record({
			actorId: input.actorId ?? null,
			action,
			targetType: 'plugin',
			targetId: review.id,
			detail: {
				version: review.version,
				previousVersion,
				source: staged.source,
				integrity: staged.integrity,
				reviewId: staged.reviewId,
				reviewDigest: staged.reviewDigest,
				overrideCooldown: Boolean(input.overrideCooldown && review.cooldownBlocked),
				acknowledgeDestructiveSql: Boolean(
					input.acknowledgeDestructiveSql && review.hasDestructiveSql,
				),
				acknowledgeOriginChange: input.acknowledgeOriginChange ?? false,
			},
			createdAt: installedAt,
		})

		this.#stagedReviews.delete(staged.reviewId)

		return {
			action,
			plugin: pluginRecord,
			version: versionRecord,
			previousVersion,
			auditEntry,
			reloadCount: this.#reloadCount,
			restartSuggested: this.isRestartSuggested(),
		}
	}

	/**
	 * Rolls back a plugin to a previously retained version in `registryStore`.
	 */
	async rollbackToVersion(input: RollbackVersionInput): Promise<RollbackVersionResult> {
		const nowMs = input.now ?? this.#now()
		this.#sudo.require(input.sessionId, nowMs)

		const existingPlugin = await this.#registryStore.getPlugin(input.pluginId)
		const target = await this.#registryStore.getVersion(input.pluginId, input.targetVersion)
		if (!target) {
			throw new PluginInstallError(
				'UNKNOWN_VERSION',
				`Version "${input.targetVersion}" is not recorded for plugin "${input.pluginId}"`,
				{ pluginId: input.pluginId, targetVersion: input.targetVersion },
			)
		}

		const previousVersion = existingPlugin?.version ?? null

		if (input.activateVersion) {
			await input.activateVersion({
				pluginId: input.pluginId,
				targetVersion: input.targetVersion,
				previousVersion,
				versionRecord: target,
			})
		}

		const activeVersion = await this.#registryStore.setActiveVersion(
			input.pluginId,
			input.targetVersion,
		)
		if (!activeVersion) {
			throw new PluginInstallError(
				'UNKNOWN_VERSION',
				`Version "${input.targetVersion}" is no longer available for plugin "${input.pluginId}"`,
				{ pluginId: input.pluginId, targetVersion: input.targetVersion },
			)
		}

		const updatedAt = new Date(nowMs)
		const plugin = await this.#registryStore.upsertPlugin({
			id: input.pluginId,
			version: input.targetVersion,
			source: existingPlugin?.source ?? 'local',
			enabled: existingPlugin?.enabled ?? true,
			status: 'active',
			error: null,
			updatedAt,
		})

		this.#reloadCount += 1

		const auditEntry = await this.#auditLog.record({
			actorId: input.actorId ?? null,
			action: 'plugin.rollback',
			targetType: 'plugin',
			targetId: input.pluginId,
			detail: {
				targetVersion: input.targetVersion,
				previousVersion,
			},
			createdAt: updatedAt,
		})

		return {
			plugin,
			version: activeVersion,
			previousVersion,
			auditEntry,
			reloadCount: this.#reloadCount,
			restartSuggested: this.isRestartSuggested(),
		}
	}

	/**
	 * Uninstalls a plugin, optionally invoking `deactivateModule` before removing
	 * it from `registryStore`, and records an audit log entry.
	 */
	async uninstall(input: UninstallPluginInput): Promise<UninstallPluginResult> {
		const nowMs = input.now ?? this.#now()
		this.#sudo.require(input.sessionId, nowMs)

		const existingPlugin = await this.#registryStore.getPlugin(input.pluginId)
		if (!existingPlugin) {
			throw new PluginInstallError(
				'UNKNOWN_VERSION',
				`Plugin "${input.pluginId}" is not installed`,
				{ pluginId: input.pluginId },
			)
		}

		if (input.deactivateModule) {
			await input.deactivateModule({
				pluginId: input.pluginId,
				version: existingPlugin.version,
				plugin: existingPlugin,
			})
		}

		const deleted = await this.#registryStore.deletePlugin(input.pluginId)
		// ESM modules cannot be unloaded, so an uninstall leaves dead module code in memory.
		this.#reloadCount += 1
		const auditEntry = await this.#auditLog.record({
			actorId: input.actorId ?? null,
			action: 'plugin.uninstall',
			targetType: 'plugin',
			targetId: input.pluginId,
			detail: {
				previousVersion: existingPlugin.version,
				source: existingPlugin.source,
				deleted,
			},
			createdAt: new Date(nowMs),
		})

		return {
			pluginId: input.pluginId,
			previousVersion: existingPlugin.version,
			deleted,
			auditEntry,
			reloadCount: this.#reloadCount,
			restartSuggested: this.isRestartSuggested(),
		}
	}

	getReloadCount(): number {
		return this.#reloadCount
	}

	isRestartSuggested(threshold: number = this.#restartThreshold): boolean {
		return this.#reloadCount >= threshold
	}

	/**
	 * Resolves the review to confirm. Only reviews produced by `stageReview` on this engine are
	 * accepted: a caller-supplied `stagedReview` must match the stored entry by both `reviewId`
	 * and exact `reviewDigest`, and the stored entry (never the caller's object) is used.
	 */
	#resolveStagedReview(input: ConfirmInstallInput): StagedPluginReview {
		const lookupId = input.reviewId ?? input.stagedReview?.reviewId
		const staged = lookupId !== undefined ? this.#stagedReviews.get(lookupId) : undefined
		if (!staged) {
			throw new PluginInstallError(
				'INVALID_REVIEW',
				lookupId !== undefined
					? `Staged review "${lookupId}" was not found`
					: 'A staged review or valid reviewId is required',
				{ reviewId: lookupId ?? null },
			)
		}

		if (input.stagedReview !== undefined) {
			if (
				input.stagedReview.reviewId !== staged.reviewId ||
				input.stagedReview.reviewDigest !== staged.reviewDigest
			) {
				throw new PluginInstallError(
					'INVALID_REVIEW',
					`Staged review "${input.stagedReview.reviewId}" does not match the review staged by this installer`,
					{ reviewId: input.stagedReview.reviewId },
				)
			}
		}

		const recomputedDigest = computeReviewDigest(staged.review, staged.source, staged.integrity)
		if (staged.reviewDigest !== recomputedDigest) {
			throw new PluginInstallError(
				'INVALID_REVIEW',
				`Staged review "${staged.reviewId}" digest verification failed`,
				{ reviewId: staged.reviewId },
			)
		}

		if (
			input.expectedReviewDigest !== undefined &&
			input.expectedReviewDigest !== staged.reviewDigest
		) {
			throw new PluginInstallError(
				'INVALID_REVIEW',
				`Staged review "${staged.reviewId}" does not match expected digest`,
				{
					reviewId: staged.reviewId,
					expectedReviewDigest: input.expectedReviewDigest,
					actualReviewDigest: staged.reviewDigest,
				},
			)
		}

		return staged
	}

	/**
	 * Re-audits the plugin files on disk and fails if they no longer match the confirmed review
	 * (new links/special files, or any added, removed, or edited file).
	 */
	async #reverifyFiles(pluginDir: string, staged: StagedPluginReview): Promise<void> {
		const { review } = staged
		let current: PluginInstallReview
		try {
			current = await buildPluginInstallReview(pluginDir)
		} catch (error) {
			throw new PluginInstallError(
				'STAGED_FILES_CHANGED',
				`Staged files of plugin "${review.id}" could not be re-verified: ${error instanceof Error ? error.message : String(error)}`,
				{ pluginId: review.id, reviewId: staged.reviewId },
			)
		}

		if (current.symlinkViolations.length > 0) {
			throw new PluginInstallError(
				'SYMLINK_VIOLATION',
				`Plugin "${review.id}" contains forbidden symlink, hardlink, or special-file entries`,
				{ pluginId: review.id, violations: current.symlinkViolations },
			)
		}

		if (
			current.id !== review.id ||
			current.version !== review.version ||
			current.contentDigest !== review.contentDigest
		) {
			throw new PluginInstallError(
				'STAGED_FILES_CHANGED',
				`Staged files of plugin "${review.id}@${review.version}" changed after review`,
				{ pluginId: review.id, version: review.version, reviewId: staged.reviewId },
			)
		}
	}
}
