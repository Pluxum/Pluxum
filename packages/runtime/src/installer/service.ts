import { randomUUID } from 'node:crypto'
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { PLUGIN_API_VERSION, PLUGIN_ID_RE } from '@pluxum/sdk'
import semver from 'semver'
import { isEnoent, runSequential } from '../internal.ts'
import type { PluxumRuntime, SuspendedExternalPlugin } from '../lifecycle/container.ts'
import {
	DEFAULT_PLUGIN_ARCHIVE_LIMITS,
	unpackPluginArchive,
	type PluginArchiveLimits,
} from './archive.ts'
import {
	PluginInstallerEngine,
	verifyIntegrityDigest,
	type ConfirmInstallResult,
	type RollbackVersionResult,
	type StagedPluginReview,
	type UninstallPluginResult,
} from './engine.ts'
import { PluginInstallError } from './errors.ts'
import { createNpmRegistryClient, type NpmRegistryClient } from './npm-registry.ts'
import { compareOrigins, originOf, type PluginOriginChange } from './origin.ts'
import { createSigstoreVerify, verifyNpmProvenance, type SigstoreVerify } from './provenance.ts'
import type { StoredPluginRecord, StoredPluginVersionRecord } from './registry-store.ts'
import { buildPluginInstallReview, type PluginInstallReview } from './review.ts'
import {
	blocksInstall,
	PluginSafetyList,
	type PluginAdvisory,
	type SafetyListSource,
	type SafetyListStatus,
} from './safety-list.ts'

const NPM_SOURCE_PREFIX = 'npm:'
const STAGING_DIR = '.staging'
const SIGSTORE_CACHE_DIR = '.sigstore'
const SAFETY_LIST_FILE = '.safety/list.jws'
/** Row of `pluxum.config` that holds the admin's choice. */
const SAFETY_CONFIG_ID = 'plugin-safety'
const SAFETY_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000
const SAFETY_RETRY_INTERVAL_MS = 15 * 60 * 1000
/** A slow market may hold up a start only this long. */
const SAFETY_BOOT_TIMEOUT_MS = 5_000
const REVIEW_TTL_MS = 60 * 60 * 1000
const MAX_STAGED_REVIEWS = 10

export interface PluginInstallServiceOptions {
	readonly runtime: PluxumRuntime
	/** Holds `<id>@<version>/` for every installed version. It must survive restarts. */
	readonly pluginsDir: string
	/** npm registry base URL; defaults to the public one. */
	readonly registry?: string
	readonly registryClient?: NpmRegistryClient
	readonly verifySigstore?: SigstoreVerify
	readonly archiveLimits?: Partial<PluginArchiveLimits>
	/** Where to read recalls and reviews from. Without it nothing is recalled. */
	readonly safetyList?: SafetyListSource
	readonly now?: () => number
}

export interface PluginSafetyStatus extends SafetyListStatus {
	/** Whether a plugin recalled as malicious is stopped without asking. */
	readonly autoDisable: boolean
}

export interface StageNpmPluginInput {
	readonly name: string
	/** Exact version or dist-tag; defaults to `latest`. */
	readonly version?: string
}

/** A staged review with what an admin needs to know about this host to decide on it. */
export interface PendingPluginInstall extends StagedPluginReview {
	readonly expiresAt: string
	/** npm's deprecation message for this version. */
	readonly deprecated: string | undefined
	/** The version an install would replace. */
	readonly installedVersion: string | null
	/** Migrations of the review that this database already has; they do not run again. */
	readonly appliedMigrations: readonly string[]
	/** Signs that someone else made this version than the installed one. */
	readonly originChanges: readonly PluginOriginChange[]
	/** Recalls of this version that do not forbid installing it. */
	readonly advisories: readonly PluginAdvisory[]
}

export interface InstalledPlugin {
	readonly record: StoredPluginRecord
	readonly packageName: string
	/** Every version kept on this host, newest first. */
	readonly versions: readonly StoredPluginVersionRecord[]
	/** What the safety list says about the active version, worst first. */
	readonly advisories: readonly PluginAdvisory[]
}

export interface ConfirmStagedInstallInput {
	readonly reviewId: string
	/** Digest of the review the admin saw; a different one is refused. */
	readonly reviewDigest: string
	readonly sessionId: string
	readonly actorId?: string | null
	readonly overrideCooldown?: boolean
	readonly acknowledgeDestructiveSql?: boolean
	readonly acknowledgeOriginChange?: boolean
}

interface PluginVersionInput {
	readonly pluginId: string
	readonly sessionId: string
	readonly actorId?: string | null
}

export interface LoadInstalledResult {
	readonly loaded: readonly string[]
	readonly failed: readonly string[]
	readonly skipped: readonly string[]
	/** Recalled as malicious, so their code was not even read. */
	readonly quarantined: readonly string[]
}

interface StagedFiles {
	readonly dir: string
	readonly expiresAt: number
	readonly deprecated: string | undefined
}

interface PluginRequirements {
	readonly id: string
	readonly inject: readonly string[]
	readonly provides: string | null
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error)
}

/**
 * Installs plugins from npm into a running host. The order never changes: download, check the hash
 * and provenance, unpack, review without running anything, and only once an admin confirms, migrate
 * and import. A failure after that point puts the previous version back; applied migrations stay.
 */
export class PluginInstallService {
	readonly #runtime: PluxumRuntime
	readonly #pluginsDir: string
	readonly #engine: PluginInstallerEngine
	readonly #registry: NpmRegistryClient
	readonly #verifySigstore: SigstoreVerify
	readonly #limits: PluginArchiveLimits
	readonly #safety: PluginSafetyList | undefined
	readonly #now: () => number
	/** Content already imported per directory: Node would return the old module for new content. */
	readonly #imported = new Map<string, string>()
	readonly #staged = new Map<string, StagedFiles>()
	#tail: Promise<unknown> = Promise.resolve()

	constructor(options: PluginInstallServiceOptions) {
		this.#runtime = options.runtime
		this.#pluginsDir = resolve(options.pluginsDir)
		this.#now = options.now ?? (() => Date.now())
		this.#registry =
			options.registryClient ?? createNpmRegistryClient({ registry: options.registry })
		this.#verifySigstore =
			options.verifySigstore ??
			createSigstoreVerify({ tufCachePath: resolve(this.#pluginsDir, SIGSTORE_CACHE_DIR) })
		this.#limits = { ...DEFAULT_PLUGIN_ARCHIVE_LIMITS, ...options.archiveLimits }
		this.#safety =
			options.safetyList &&
			new PluginSafetyList({
				...options.safetyList,
				cacheFile: resolve(this.#pluginsDir, SAFETY_LIST_FILE),
				warn: (message, context) => this.#runtime.getLogger().warn(context, message),
				now: this.#now,
			})
		this.#engine = new PluginInstallerEngine({
			registryStore: this.#runtime.getRegistryStore(),
			sudo: this.#runtime.getSudo(),
			auditLog: this.#runtime.getAuditStore(),
			now: this.#now,
		})
	}

	/** Downloads and checks a release and describes what installing it would do. Runs none of it. */
	async stageFromNpm(input: StageNpmPluginInput): Promise<StagedPluginReview> {
		await this.#exclusive(async () => {
			await mkdir(this.#pluginsDir, { recursive: true })
			await this.#dropExpiredReviews()
			const oldest = [...this.#staged.keys()].slice(0, 1 - MAX_STAGED_REVIEWS)
			await runSequential(oldest, (id) => this.#dropReview(id))
		})
		// Not under the lock: a slow registry must not hold up a rollback or uninstall.
		const release = await this.#registry.resolve(input.name, input.version)
		this.#assertNotRecalled(release.name, release.version)
		const archive = await this.#registry.download(release, this.#limits.maxArchiveBytes)
		if (!verifyIntegrityDigest(archive, release.integrity)) {
			throw new PluginInstallError(
				'INTEGRITY_MISMATCH',
				`The tarball of "${release.name}@${release.version}" does not match its published hash`,
				{ expectedIntegrity: release.integrity },
			)
		}
		const sigstore = release.hasProvenance
			? await verifyNpmProvenance(
					release,
					await this.#registry.attestations(release),
					this.#verifySigstore,
				)
			: undefined

		const stagedDir = resolve(this.#pluginsDir, STAGING_DIR, randomUUID())
		let reviewId: string | undefined
		try {
			await unpackPluginArchive(archive, stagedDir, this.#limits)
			const staged = await this.#engine
				.stageReview({
					stagedDir,
					source: `${NPM_SOURCE_PREFIX}${release.name}`,
					archiveBuffer: archive,
					expectedIntegrity: release.integrity,
					// An unparsable date counts as too new, unlike an absent one.
					publishedAt: release.publishedAt ?? 'unknown',
					publisher: release.publisher,
					sigstore,
					marketReviewed: this.#safety?.isReviewed(
						release.name,
						release.version,
						release.integrity,
					),
				})
				.catch((error: unknown) => {
					if (error instanceof PluginInstallError) throw error
					throw new PluginInstallError(
						'ARCHIVE_REJECTED',
						`"${release.name}@${release.version}" is not a valid Pluxum plugin: ${messageOf(error).replaceAll(stagedDir, 'package')}`,
						undefined,
						{ cause: error },
					)
				})
			reviewId = staged.reviewId
			const { review } = staged
			if (review.name !== release.name || review.version !== release.version) {
				throw new PluginInstallError(
					'MANIFEST_MISMATCH',
					`The package.json inside "${release.name}@${release.version}" says "${review.name}@${review.version}"`,
				)
			}
			await this.#assertInstallable(staged)
			this.#staged.set(staged.reviewId, {
				dir: stagedDir,
				expiresAt: this.#now() + REVIEW_TTL_MS,
				deprecated: release.deprecated,
			})
			return staged
		} catch (error) {
			if (reviewId !== undefined) this.#engine.discardReview(reviewId)
			await rm(stagedDir, { recursive: true, force: true })
			throw error
		}
	}

	/** The staged review as it stands now, or `INVALID_REVIEW` once it has expired. */
	async getPendingInstall(reviewId: string): Promise<PendingPluginInstall> {
		const files = this.#staged.get(reviewId)
		const staged = this.#engine.getStagedReview(reviewId)
		if (!files || !staged || files.expiresAt <= this.#now()) throw unknownReview(reviewId)
		const { id } = staged.review
		const [installed, appliedMigrations] = await Promise.all([
			this.#runtime.getRegistryStore().getPlugin(id),
			this.#runtime.listAppliedMigrations(id),
		])
		return {
			...staged,
			expiresAt: new Date(files.expiresAt).toISOString(),
			deprecated: files.deprecated,
			installedVersion: installed?.version ?? null,
			appliedMigrations,
			originChanges: await this.#originChanges(staged.review, installed),
			advisories: this.#advisoriesFor(staged.review.name, staged.review.version),
		}
	}

	/** Plugins installed from npm, whether or not they could be loaded. */
	async listInstalled(): Promise<readonly InstalledPlugin[]> {
		const store = this.#runtime.getRegistryStore()
		const records = (await store.listPlugins()).filter(isNpmPlugin)
		return Promise.all(
			records.map(async (record) => ({
				record,
				packageName: packageNameOf(record),
				advisories: this.#advisoriesFor(packageNameOf(record), record.version),
				versions: (await store.listVersions(record.id)).toSorted((a, b) =>
					semver.rcompare(a.version, b.version),
				),
			})),
		)
	}

	discardReview(reviewId: string): Promise<void> {
		return this.#exclusive(() => this.#dropReview(reviewId))
	}

	/** Installs or upgrades to a staged release. */
	confirmInstall(input: ConfirmStagedInstallInput): Promise<ConfirmInstallResult> {
		return this.#exclusive(async () => {
			this.#runtime.getSudo().require(input.sessionId, this.#now())
			await this.#dropExpiredReviews()
			const staged = this.#engine.getStagedReview(input.reviewId)
			if (!staged) throw unknownReview(input.reviewId)
			if (this.#runtime.isSafeMode()) {
				throw new PluginInstallError('SAFE_MODE', 'Plugins cannot be installed in safe mode')
			}
			await this.#assertInstallable(staged)
			const { review } = staged
			const { id, version } = review
			this.#assertNotRecalled(review.name, version)
			const pluginDir = this.#versionDir(id, version)
			this.#assertImportable(pluginDir, review.contentDigest)
			const previous = await this.#runtime.getRegistryStore().getPlugin(id)
			this.#assertServices(review, previous?.enabled ?? true)
			const originChanges = await this.#originChanges(review, previous)
			if (originChanges.length > 0 && !input.acknowledgeOriginChange) {
				throw new PluginInstallError(
					'ORIGIN_CHANGE_UNCONFIRMED',
					`"${id}@${version}" does not come from where the installed version came from`,
					{ pluginId: id, version, changes: originChanges },
				)
			}
			let promoted = false
			let replaced = false
			let suspended: SuspendedExternalPlugin | undefined
			try {
				const result = await this.#engine.confirmInstall({
					sessionId: input.sessionId,
					actorId: input.actorId,
					reviewId: input.reviewId,
					expectedReviewDigest: input.reviewDigest,
					overrideCooldown: input.overrideCooldown,
					acknowledgeDestructiveSql: input.acknowledgeDestructiveSql,
					acknowledgeOriginChange: originChanges.length > 0,
					promoteFiles: async () => {
						// Only a crashed install leaves a directory behind that no version record names.
						await rm(pluginDir, { recursive: true, force: true })
						await rename(review.pluginDir, pluginDir)
						promoted = true
						return pluginDir
					},
					runMigrations: async () => {
						if (this.#runtime.getState(id)) suspended = await this.#runtime.suspendExternal(id)
						await this.#wrap('MIGRATION_FAILED', `Migrations of "${id}@${version}" failed`, () =>
							this.#runtime.migrateExternal(id, review.migrations),
						)
					},
					activateModule: async () => {
						replaced = true
						this.#imported.set(pluginDir, review.contentDigest)
						await this.#wrap('ACTIVATION_FAILED', `"${id}@${version}" could not be started`, () =>
							this.#runtime.activateExternal(pluginDir, {
								enabled: previous?.enabled ?? true,
								replaces: suspended,
							}),
						)
					},
				})
				this.#staged.delete(input.reviewId)
				return result
			} catch (error) {
				// Before the files moved nothing changed, and the review can be confirmed again.
				if (!promoted) throw error
				await this.#restore({ id, failedVersion: version, previous, suspended, replaced })
				await this.#dropReview(input.reviewId)
				await rm(pluginDir, { recursive: true, force: true })
				await this.#runtime.recordAudit({
					actorId: input.actorId ?? null,
					action: previous ? 'plugin.upgrade_failed' : 'plugin.install_failed',
					targetType: 'plugin',
					targetId: id,
					detail: {
						version,
						previousVersion: previous?.version ?? null,
						source: staged.source,
						error: messageOf(error),
					},
					createdAt: new Date(this.#now()),
				})
				throw error
			}
		})
	}

	/** Switches to another installed version. The database keeps its newer migrations. */
	rollback(
		input: PluginVersionInput & { readonly targetVersion: string },
	): Promise<RollbackVersionResult> {
		return this.#exclusive(async () => {
			this.#runtime.getSudo().require(input.sessionId, this.#now())
			const { pluginId, targetVersion } = input
			const store = this.#runtime.getRegistryStore()
			const previous = await this.#requireInstalled(pluginId)
			if (previous.version === targetVersion) {
				throw new PluginInstallError(
					'VERSION_ALREADY_INSTALLED',
					`"${pluginId}@${targetVersion}" is already the active version`,
				)
			}
			this.#assertNotRecalled(packageNameOf(previous), targetVersion)
			const pluginDir = this.#versionDir(pluginId, targetVersion)
			if (!(await store.getVersion(pluginId, targetVersion)) || !(await isDirectory(pluginDir))) {
				throw new PluginInstallError(
					'UNKNOWN_VERSION',
					`"${pluginId}@${targetVersion}" is not kept on this host`,
					{ pluginId, targetVersion },
				)
			}
			const target = await this.#reviewInstalled(pluginDir, pluginId, targetVersion)
			this.#assertServices(target, previous.enabled)

			let replaced = false
			let suspended: SuspendedExternalPlugin | undefined
			try {
				return await this.#engine.rollbackToVersion({
					sessionId: input.sessionId,
					actorId: input.actorId,
					pluginId,
					targetVersion,
					activateVersion: async () => {
						// Safe mode has no external plugin loaded; the next normal start picks this version up.
						if (this.#runtime.isSafeMode()) return
						if (this.#runtime.getState(pluginId)) {
							suspended = await this.#runtime.suspendExternal(pluginId)
						}
						replaced = true
						this.#imported.set(pluginDir, target.contentDigest)
						await this.#wrap(
							'ACTIVATION_FAILED',
							`"${pluginId}@${targetVersion}" could not be started`,
							() =>
								this.#runtime.activateExternal(pluginDir, {
									enabled: previous.enabled,
									replaces: suspended,
								}),
						)
					},
				})
			} catch (error) {
				await this.#restore({ id: pluginId, previous, suspended, replaced })
				throw error
			}
		})
	}

	/** Removes the plugin and all its versions. Its tables, config, and secrets stay. */
	uninstall(input: PluginVersionInput): Promise<UninstallPluginResult> {
		return this.#exclusive(async () => {
			this.#runtime.getSudo().require(input.sessionId, this.#now())
			const { pluginId } = input
			const previous = await this.#requireInstalled(pluginId)
			let suspended: SuspendedExternalPlugin | undefined
			let result: UninstallPluginResult
			try {
				result = await this.#engine.uninstall({
					sessionId: input.sessionId,
					actorId: input.actorId,
					pluginId,
					deactivateModule: async () => {
						if (this.#runtime.getState(pluginId)) {
							suspended = await this.#runtime.suspendExternal(pluginId)
						}
					},
				})
			} catch (error) {
				if ((await this.#runtime.getRegistryStore().getPlugin(pluginId)) !== null) {
					await this.#restore({ id: pluginId, previous, suspended, replaced: false })
				} else if (suspended) {
					await this.#runtime.startDependents(suspended)
				}
				throw error
			}
			if (suspended) await this.#runtime.startDependents(suspended)
			await this.#removeVersionDirs(pluginId)
			return result
		})
	}

	/**
	 * Imports and registers every installed plugin. Call it after the built-ins are registered and
	 * before `runtime.startAll()`. A plugin that cannot be loaded is marked as failed and skipped, and
	 * so is one recalled as malicious: importing a module already runs it.
	 */
	async loadInstalled(): Promise<LoadInstalledResult> {
		await rm(resolve(this.#pluginsDir, STAGING_DIR), { recursive: true, force: true })
		const store = this.#runtime.getRegistryStore()
		const installed = (await store.listPlugins()).filter(isNpmPlugin)
		await this.#safety?.load()
		if (installed.length > 0 && !this.#runtime.isSafeMode()) {
			await this.#safety?.refresh(SAFETY_BOOT_TIMEOUT_MS)
		}
		const loaded: string[] = []
		const failed: string[] = []
		const skipped: string[] = []
		const quarantined: string[] = []
		await runSequential(installed, async (record) => {
			if (this.#runtime.isSafeMode()) {
				skipped.push(record.id)
				return
			}
			// A dev server that boots again keeps its runtime.
			if (this.#runtime.getState(record.id)?.source === 'external') return
			const recall = await this.#recallOf(record)
			if (recall) {
				quarantined.push(record.id)
				await this.#markQuarantined(record, recall)
				return
			}
			try {
				await this.#loadInstalledPlugin(record)
				loaded.push(record.id)
				if (record.status === 'quarantined') await this.#markReleased(record)
				else if (record.status === 'failed') {
					await store.upsertPlugin({
						...record,
						status: 'active',
						error: null,
						updatedAt: undefined,
					})
				}
			} catch (error) {
				failed.push(record.id)
				this.#runtime
					.getLogger()
					.error({ plugin: record.id, version: record.version, error }, 'Plugin failed to load')
				await store.upsertPlugin({
					...record,
					status: 'failed',
					error: messageOf(error),
					updatedAt: undefined,
				})
			}
		})
		if (skipped.length > 0) {
			this.#runtime
				.getLogger()
				.warn({ plugins: skipped }, 'Safe mode: installed plugins not loaded')
		}
		return { loaded, failed, skipped, quarantined }
	}

	/** `null` on a host without a safety list. */
	async getSafetyStatus(): Promise<PluginSafetyStatus | null> {
		return this.#safety
			? { ...this.#safety.status(), autoDisable: await this.#autoDisable() }
			: null
	}

	/** Fetches a newer safety list, if there is one, and stops or starts plugins accordingly. */
	async checkSafety(): Promise<PluginSafetyStatus | null> {
		if (!this.#safety) return null
		await this.#safety.refresh()
		await this.#exclusive(() => this.#applyRecalls())
		return this.getSafetyStatus()
	}

	/** Runs `checkSafety` every few hours until the returned function is called. */
	startSafetyChecks(): () => void {
		const safety = this.#safety
		if (!safety) return () => {}
		let timer: NodeJS.Timeout | undefined
		let stopped = false
		const schedule = (delayMs: number) => {
			// Spread out, so that hosts started together do not ask together.
			if (!stopped) timer = setTimeout(run, delayMs * (0.9 + Math.random() * 0.2)).unref()
		}
		const run = () => {
			void this.checkSafety()
				.catch((error: unknown) =>
					this.#runtime.getLogger().error({ error }, 'Plugin safety check failed'),
				)
				.then(() =>
					schedule(
						safety.status().error === null ? SAFETY_CHECK_INTERVAL_MS : SAFETY_RETRY_INTERVAL_MS,
					),
				)
		}
		schedule(safety.status().checkedAt === null ? 0 : SAFETY_CHECK_INTERVAL_MS)
		return () => {
			stopped = true
			clearTimeout(timer)
		}
	}

	/** Whether plugins recalled as malicious are stopped. Takes effect at once, either way. */
	setAutoDisable(input: {
		readonly enabled: boolean
		readonly sessionId: string
		readonly actorId?: string | null
	}): Promise<void> {
		return this.#exclusive(async () => {
			this.#runtime.getSudo().require(input.sessionId, this.#now())
			await this.#runtime.getConfigStore().set(SAFETY_CONFIG_ID, { autoDisable: input.enabled })
			await this.#runtime.recordAudit({
				actorId: input.actorId ?? null,
				action: 'plugin.auto_disable',
				targetType: 'plugin',
				targetId: '*',
				detail: { enabled: input.enabled },
				createdAt: new Date(this.#now()),
			})
			await this.#applyRecalls()
		})
	}

	async #autoDisable(): Promise<boolean> {
		const stored = (await this.#runtime.getConfigStore().get(SAFETY_CONFIG_ID))?.value
		return !(
			typeof stored === 'object' &&
			stored !== null &&
			Reflect.get(stored, 'autoDisable') === false
		)
	}

	#advisoriesFor(packageName: string, version: string): readonly PluginAdvisory[] {
		return this.#safety?.advisoriesFor(packageName, version) ?? []
	}

	#assertNotRecalled(packageName: string, version: string): void {
		const recall = this.#advisoriesFor(packageName, version).find(blocksInstall)
		if (!recall) return
		const reason = recall.reason.en ?? Object.values(recall.reason)[0]
		throw new PluginInstallError(
			'ADVISORY_BLOCKED',
			`"${packageName}@${version}" was recalled (${recall.id})${reason ? `: ${reason}` : ''}`,
			{ advisory: recall },
		)
	}

	/** The recall that keeps this plugin from running, if there is one. */
	async #recallOf(record: StoredPluginRecord): Promise<PluginAdvisory | undefined> {
		const recall = this.#advisoriesFor(packageNameOf(record), record.version).find(
			(advisory) => advisory.level === 'malicious',
		)
		return recall && (await this.#autoDisable()) ? recall : undefined
	}

	/** Stops plugins recalled as malicious, and starts those whose recall was withdrawn. */
	async #applyRecalls(): Promise<void> {
		const installed = (await this.#runtime.getRegistryStore().listPlugins()).filter(isNpmPlugin)
		await runSequential(installed, async (record) => {
			try {
				const recall = await this.#recallOf(record)
				if (recall === undefined) {
					if (record.status === 'quarantined') await this.#release(record)
					return
				}
				const suspended = this.#runtime.getState(record.id)
					? await this.#runtime.suspendExternal(record.id, { withdrawWeb: true })
					: undefined
				await this.#markQuarantined(record, recall)
				if (suspended) await this.#runtime.startDependents(suspended)
			} catch (error) {
				this.#runtime
					.getLogger()
					.error({ plugin: record.id, error }, 'Could not apply the safety list to a plugin')
			}
		})
	}

	async #markQuarantined(record: StoredPluginRecord, recall: PluginAdvisory): Promise<void> {
		if (record.status === 'quarantined') return
		await this.#runtime.getRegistryStore().upsertPlugin({
			...record,
			status: 'quarantined',
			error: null,
			updatedAt: undefined,
		})
		this.#runtime
			.getLogger()
			.error(
				{ plugin: record.id, version: record.version, advisory: recall.id },
				'Plugin recalled as malicious and stopped; change every secret it could read',
			)
		await this.#auditRecall(record, 'plugin.quarantine', { advisory: recall.id })
	}

	async #release(record: StoredPluginRecord): Promise<void> {
		if (!this.#runtime.isSafeMode()) {
			const pluginDir = this.#versionDir(record.id, record.version)
			try {
				const review = await this.#reviewInstalled(pluginDir, record.id, record.version)
				this.#imported.set(pluginDir, review.contentDigest)
				await this.#runtime.activateExternal(pluginDir, { enabled: record.enabled })
			} catch (error) {
				await this.#runtime.getRegistryStore().upsertPlugin({
					...record,
					status: 'failed',
					error: messageOf(error),
					updatedAt: undefined,
				})
				throw error
			}
		}
		await this.#markReleased(record)
	}

	async #markReleased(record: StoredPluginRecord): Promise<void> {
		await this.#runtime.getRegistryStore().upsertPlugin({
			...record,
			status: 'active',
			error: null,
			updatedAt: undefined,
		})
		await this.#auditRecall(record, 'plugin.release', {})
	}

	async #auditRecall(
		record: StoredPluginRecord,
		action: string,
		detail: Readonly<Record<string, unknown>>,
	): Promise<void> {
		await this.#runtime.recordAudit({
			actorId: null,
			action,
			targetType: 'plugin',
			targetId: record.id,
			detail: { version: record.version, source: record.source, ...detail },
			createdAt: new Date(this.#now()),
		})
	}

	async #originChanges(
		review: PluginInstallReview,
		installed: StoredPluginRecord | null,
	): Promise<readonly PluginOriginChange[]> {
		if (!installed) return []
		const current = await this.#runtime.getRegistryStore().getVersion(review.id, installed.version)
		return compareOrigins(current?.origin ?? null, originOf(review))
	}

	async #loadInstalledPlugin(record: StoredPluginRecord): Promise<void> {
		const pluginDir = this.#versionDir(record.id, record.version)
		const review = await this.#reviewInstalled(pluginDir, record.id, record.version)
		this.#imported.set(pluginDir, review.contentDigest)
		await this.#runtime.loadExternal(pluginDir)
	}

	/** Checks an installed version again: files may have been touched, or the host upgraded. */
	async #reviewInstalled(
		pluginDir: string,
		id: string,
		version: string,
	): Promise<PluginInstallReview> {
		const review = await buildPluginInstallReview(pluginDir)
		if (review.id !== id || review.version !== version || review.symlinkViolations.length > 0) {
			throw new PluginInstallError(
				'STAGED_FILES_CHANGED',
				`The files of "${id}@${version}" on this host were changed`,
				{ pluginId: id, version },
			)
		}
		assertEngine(id, review.engine)
		this.#assertImportable(pluginDir, review.contentDigest)
		return review
	}

	/** Undoes a failed change: whatever is registered now goes, `previous` comes back. */
	async #restore(change: {
		readonly id: string
		readonly failedVersion?: string
		readonly previous: StoredPluginRecord | null
		readonly suspended: SuspendedExternalPlugin | undefined
		/** The new version may be registered; otherwise what runs is still the previous one. */
		readonly replaced: boolean
	}): Promise<void> {
		const { id, failedVersion, previous, suspended } = change
		const replacement =
			change.replaced && this.#runtime.getState(id)
				? await this.#runtime.suspendExternal(id)
				: undefined
		const store = this.#runtime.getRegistryStore()
		try {
			if (previous) {
				await store.upsertPlugin({ ...previous, updatedAt: undefined })
				await store.setActiveVersion(id, previous.version)
				if (failedVersion !== undefined) await store.deleteVersion(id, failedVersion)
			} else {
				await store.deletePlugin(id)
			}
		} catch (error) {
			// The code still goes back; a database that is down is reported by the original error.
			this.#runtime.getLogger().error({ plugin: id, error }, 'Could not restore plugin records')
		}
		if (suspended) await this.#runtime.resumeExternal(suspended)
		else if (replacement) await this.#runtime.startDependents(replacement)
	}

	async #assertInstallable(staged: StagedPluginReview): Promise<void> {
		const { review, source } = staged
		assertEngine(review.id, review.engine)
		if (semver.valid(review.version) !== review.version) {
			throw new PluginInstallError(
				'MANIFEST_MISMATCH',
				`"${review.version}" is not a normalized semantic version`,
			)
		}
		const store = this.#runtime.getRegistryStore()
		const existing = await store.getPlugin(review.id)
		if (
			this.#runtime.getState(review.id)?.source === 'builtin' ||
			(existing && !isNpmPlugin(existing))
		) {
			throw new PluginInstallError(
				'PLUGIN_ID_CONFLICT',
				`Plugin ID "${review.id}" belongs to a built-in plugin`,
				{ pluginId: review.id },
			)
		}
		if (!existing) return
		if (existing.source !== source) {
			throw new PluginInstallError(
				'SOURCE_MISMATCH',
				`Plugin "${review.id}" is installed from "${existing.source}", not "${source}"`,
				{ pluginId: review.id, installedSource: existing.source },
			)
		}
		if (await store.getVersion(review.id, review.version)) {
			throw new PluginInstallError(
				'VERSION_ALREADY_INSTALLED',
				`"${review.id}@${review.version}" is already on this host; switch to it instead`,
				{ pluginId: review.id, version: review.version, active: existing.version },
			)
		}
		if (semver.lt(review.version, existing.version)) {
			throw new PluginInstallError(
				'DOWNGRADE_BLOCKED',
				`"${review.id}@${review.version}" is older than the installed ${existing.version}`,
				{ pluginId: review.id, version: review.version, installedVersion: existing.version },
			)
		}
	}

	/** Checked before anything is stopped or migrated, because the plugin could not start anyway. */
	#assertServices(plugin: PluginRequirements, enabled: boolean): void {
		const missing =
			enabled && !this.#runtime.isSafeMode()
				? plugin.inject.filter((service) => this.#runtime.getService(service) === undefined)
				: []
		if (missing.length > 0) {
			throw new PluginInstallError(
				'MISSING_SERVICES',
				`Plugin "${plugin.id}" needs service(s) that are not running: ${missing.join(', ')}`,
				{ pluginId: plugin.id, missingServices: missing },
			)
		}
		const provider = plugin.provides ? this.#runtime.getServiceProvider(plugin.provides) : undefined
		if (provider !== undefined && provider !== plugin.id) {
			throw new PluginInstallError(
				'SERVICE_CONFLICT',
				`Service "${plugin.provides}" is already provided by "${provider}"`,
				{ pluginId: plugin.id, service: plugin.provides, provider },
			)
		}
	}

	#assertImportable(pluginDir: string, contentDigest: string): void {
		const imported = this.#imported.get(pluginDir)
		if (imported !== undefined && imported !== contentDigest) {
			throw new PluginInstallError(
				'RESTART_REQUIRED',
				'Different code of this exact version was already loaded; restart Pluxum first',
			)
		}
	}

	async #requireInstalled(pluginId: string): Promise<StoredPluginRecord> {
		const record = await this.#runtime.getRegistryStore().getPlugin(pluginId)
		if (!record || !isNpmPlugin(record)) {
			throw new PluginInstallError('UNKNOWN_VERSION', `Plugin "${pluginId}" is not installed`, {
				pluginId,
			})
		}
		return record
	}

	async #wrap(
		code: 'MIGRATION_FAILED' | 'ACTIVATION_FAILED',
		message: string,
		run: () => Promise<unknown>,
	): Promise<void> {
		try {
			await run()
		} catch (error) {
			throw new PluginInstallError(code, `${message}: ${messageOf(error)}`, undefined, {
				cause: error,
			})
		}
	}

	#versionDir(id: string, version: string): string {
		if (!PLUGIN_ID_RE.test(id) || semver.valid(version) !== version) {
			throw new PluginInstallError('UNKNOWN_VERSION', `"${id}@${version}" is not a plugin version`)
		}
		return resolve(this.#pluginsDir, `${id}@${version}`)
	}

	async #removeVersionDirs(id: string): Promise<void> {
		const names = await readdir(this.#pluginsDir).catch((error: unknown) => {
			if (isEnoent(error)) return []
			throw error
		})
		await Promise.all(
			names
				.filter((name) => name.startsWith(`${id}@`))
				.map((name) => rm(resolve(this.#pluginsDir, name), { recursive: true, force: true })),
		)
	}

	async #dropReview(reviewId: string): Promise<void> {
		const staged = this.#staged.get(reviewId)
		this.#staged.delete(reviewId)
		this.#engine.discardReview(reviewId)
		if (staged) await rm(staged.dir, { recursive: true, force: true })
	}

	async #dropExpiredReviews(): Promise<void> {
		const now = this.#now()
		const expired = [...this.#staged].filter(([, staged]) => staged.expiresAt <= now)
		await runSequential(expired, ([id]) => this.#dropReview(id))
	}

	/** One change at a time: installs move directories and swap plugins the others depend on. */
	#exclusive<T>(run: () => Promise<T>): Promise<T> {
		const next = this.#tail.then(run)
		this.#tail = next.catch(() => {})
		return next
	}
}

function unknownReview(reviewId: string): PluginInstallError {
	return new PluginInstallError(
		'INVALID_REVIEW',
		`Staged review "${reviewId}" was not found or has expired`,
		{ reviewId },
	)
}

function isNpmPlugin(record: StoredPluginRecord): boolean {
	return record.source.startsWith(NPM_SOURCE_PREFIX)
}

function packageNameOf(record: StoredPluginRecord): string {
	return record.source.slice(NPM_SOURCE_PREFIX.length)
}

function assertEngine(id: string, range: string | undefined): void {
	if (range === undefined || !semver.satisfies(PLUGIN_API_VERSION, range)) {
		throw new PluginInstallError(
			'ENGINE_INCOMPATIBLE',
			range === undefined
				? `Plugin "${id}" does not declare which plugin API it supports ("pluxum.engine")`
				: `Plugin "${id}" supports plugin API ${range}, this host has ${PLUGIN_API_VERSION}`,
			{ pluginId: id, engine: range ?? null, pluginApiVersion: PLUGIN_API_VERSION },
		)
	}
}

async function isDirectory(path: string): Promise<boolean> {
	return stat(path).then(
		(entry) => entry.isDirectory(),
		(error: unknown) => {
			if (isEnoent(error)) return false
			throw error
		},
	)
}
