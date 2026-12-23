export {
	registerSharedModuleHooks,
	resolveSharedModulesWith,
	type RegisterSharedModuleHooksOptions,
	type SharedModuleHookHandle,
} from './loader/shared-modules.ts'
export {
	readPluginManifest,
	topoSortPlugins,
	type MigrationFileReview,
	type MissingDependencyInfo,
	type PluginTopologyDescriptor,
	type StaticPluginReview,
	type TopoSortResult,
} from './loader/manifest.ts'
export type { PluginMessages, PluginWebBundle } from './loader/web-bundle.ts'
export {
	ConfigApplyError,
	PluginActivationError,
	PluxumRuntime,
	RESTART_SUGGESTED_RELOAD_THRESHOLD,
	type InfrastructureComponentStatus,
	type InfrastructureStatus,
	type PluginConfigSnapshot,
	type PluginSource,
	type PluginStatus,
	type PluginWebFrontend,
	type PluxumRuntimeOptions,
	type RegisteredPluginRecord,
	type RegisterPluginOptions,
	type SecretPublicKey,
	type SuspendedExternalPlugin,
	type UpdateConfigOptions,
	SecretReentryRequiredError,
	SecretWriteError,
	type SecretInput,
} from './lifecycle/container.ts'
export {
	addKeyToKeyring,
	createKeyring,
	decryptSecret,
	encryptSecret,
	generateSecretKeyPair,
	reencryptSecret,
	removeKeyFromKeyring,
	SECRET_JWE_ALG,
	SECRET_JWE_ENC,
	type SecretKeyPair,
	type SecretKeyring,
	type SecretScope,
} from './secrets/jwe.ts'
export {
	loadOrCreateKeyringFile,
	MemorySecretStore,
	PgSecretStore,
	type SecretStore,
} from './secrets/store.ts'
export {
	ConfigRevisionConflictError,
	MemoryConfigStore,
	PgConfigStore,
	type ConfigStore,
	type StoredConfigRecord,
} from './config/store.ts'
export {
	createPgRuntimeDatabase,
	createPgliteRuntimeDatabase,
	ensureRuntimeSystemSchema,
	type RuntimeDatabase,
	type SqlExecutor,
	type SqlResult,
} from './db/driver.ts'
export {
	MigrationChecksumMismatchError,
	MigrationMissingError,
	readMigrationsFromDir,
	runPluginMigrations,
	type MigrationScript,
	type MigrationSource,
} from './migrate/runner.ts'
export {
	scanDestructiveSql,
	sha256Hex,
	type DestructiveSqlFinding,
	type DestructiveSqlKind,
} from './migrate/sql-safety.ts'
export {
	createPluginRedisView,
	NOOP_REDIS_MANAGER,
	parseRedisConnectionsEnv,
	RedisUnavailableError,
	RuntimeRedisManager,
	type RedisClient,
	type RedisConnectionConfig,
	type RedisManagerLike,
} from './infra/redis.ts'
export { RuntimeCacheManager, type RuntimeCacheOptions } from './infra/cache.ts'
export { RuntimeRatesManager, type RuntimeRatesOptions } from './infra/rates.ts'
export {
	RuntimeStorageManager,
	type RuntimeLegacyStorageFallback,
	type RuntimeStorageDriverConfig,
	type RuntimeStorageManagerOptions,
	type RuntimeStorageS3Config,
} from './infra/storage.ts'
export {
	isCredentialFreeS3Endpoint,
	legacyCredentialKey,
	legacySecretKeyCandidates,
	LegacyStorageBucketIdSchema,
	LegacyStorageBucketSchema,
	LegacyStorageBucketsSchema,
	MigratedStorageConfigSchema,
	parseS3BucketsJson,
	resolveRuntimeStorage,
	S3AccessKeyCredentialsSchema,
	selectLegacyBucket,
	type LegacyStorageBucketConfig,
	type MigratedStorageConfig,
	type ResolvedRuntimeStorage,
	type ResolveRuntimeStorageOptions,
	type S3AccessKeyCredentials,
} from './infra/legacy-storage.ts'
export { RuntimeJobsManager, type RuntimeJobsOptions } from './infra/jobs.ts'
export { RuntimeWorkersManager, type RuntimeWorkersOptions } from './infra/workers.ts'
export { createPluginOutboundHttp, fetchPublicHttp, publicHttpUrl } from './infra/http.ts'
export {
	DEFAULT_AUDIT_LOG_LIMIT,
	MAX_AUDIT_LOG_LIMIT,
	MemoryAuditLogStore,
	PgAuditLogStore,
	serializeAuditLogCsv,
	serializeAuditLogJson,
	type AuditLogEntry,
	type AuditLogFilter,
	type AuditLogPage,
	type AuditLogStore,
	type RecordAuditLogInput,
} from './audit/store.ts'
export {
	filterPluginsForSafeMode,
	isSafeModeEnabled,
	type SafeModeFilterResult,
} from './loader/safe-mode.ts'
export {
	EventLoopMonitor,
	PluginMetricsRegistry,
	type EventLoopMonitorOptions,
	type EventLoopSnapshot,
	type OperationMetricSnapshot,
	type PluginMetricKind,
	type PluginMetricSummary,
	type SlowPluginsOptions,
	type SlowPluginSummary,
} from './observability/metrics.ts'
export {
	buildPluginInstallReview,
	COOLDOWN_MS,
	isWithinCooldownPeriod,
	type BuildPluginInstallReviewOptions,
	type LinkViolationReason,
	type PluginInstallReview,
	type PluginSigstoreInfo,
	type SymlinkViolation,
} from './installer/review.ts'
export {
	DEFAULT_OIDC_AUTH_MAX_AGE_SECONDS,
	DEFAULT_OIDC_CLOCK_SKEW_SECONDS,
	DEFAULT_SUDO_TTL_MS,
	isOidcAuthTimeFresh,
	SudoManager,
	SudoRequiredError,
	type SudoManagerOptions,
	type SudoMethod,
	type SudoStatus,
} from './installer/sudo.ts'
export {
	MemoryPluginRegistryStore,
	PgPluginRegistryStore,
	type PluginRegistryStore,
	type RecordPluginVersionInput,
	type StoredPluginRecord,
	type StoredPluginVersionRecord,
	type UpsertPluginInput,
} from './installer/registry-store.ts'
export {
	DEFAULT_RESTART_SUGGESTED_THRESHOLD,
	PluginInstallError,
	PluginInstallerEngine,
	verifyIntegrityDigest,
	type ConfirmInstallInput,
	type ConfirmInstallResult,
	type InstallLifecycleContext,
	type PluginInstallErrorCode,
	type PluginInstallerEngineOptions,
	type RollbackLifecycleContext,
	type RollbackVersionInput,
	type RollbackVersionResult,
	type StagedPluginReview,
	type StageReviewInput,
	type UninstallLifecycleContext,
	type UninstallPluginInput,
	type UninstallPluginResult,
} from './installer/engine.ts'
export {
	PluginInstallService,
	type ConfirmStagedInstallInput,
	type InstalledPlugin,
	type LoadInstalledResult,
	type PendingPluginInstall,
	type PluginInstallServiceOptions,
	type PluginSafetyStatus,
	type StageNpmPluginInput,
} from './installer/service.ts'
export {
	createNpmRegistryClient,
	DEFAULT_NPM_REGISTRY,
	type NpmAttestation,
	type NpmPluginRelease,
	type NpmRegistryClient,
} from './installer/npm-registry.ts'
export {
	createSigstoreVerify,
	verifyNpmProvenance,
	type SigstoreIdentity,
	type SigstoreVerify,
} from './installer/provenance.ts'
export type { PluginOrigin, PluginOriginChange } from './installer/origin.ts'
export {
	readMarketPlugin,
	searchMarket,
	type MarketEntry,
	type MarketPage,
	type MarketPlugin,
} from './installer/market-catalog.ts'
export {
	generateSafetyListKey,
	parseSafetyListEnv,
	PluginSafetyList,
	SAFETY_LIST_TYPE,
	signSafetyList,
	type PluginAdvisory,
	type PluginAdvisoryLevel,
	type PluginSafetyListOptions,
	type SafetyListContent,
	type SafetyListKey,
	type SafetyListSource,
	type SafetyListStatus,
} from './installer/safety-list.ts'
export {
	DEFAULT_PLUGIN_ARCHIVE_LIMITS,
	unpackPluginArchive,
	type PluginArchiveLimits,
} from './installer/archive.ts'
