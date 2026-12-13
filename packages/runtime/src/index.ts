export {
	registerSharedModuleHooks,
	resolveHostSharedModules,
	resolveSharedModulesFrom,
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
export {
	PluxumRuntime,
	type PluginStatus,
	type PluxumRuntimeOptions,
	type RegisteredPluginRecord,
	type RegisterPluginOptions,
	type UpdateConfigOptions,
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
export {
	createLocalLruCache,
	RuntimeCacheManager,
	type RuntimeCacheOptions,
	type SyncLocalCache,
} from './infra/cache.ts'
export { RuntimeRatesManager, type RuntimeRatesOptions } from './infra/rates.ts'
export { RuntimeStorageManager, type RuntimeStorageDriverConfig } from './infra/storage.ts'
export { RuntimeJobsManager, type RuntimeJobsOptions } from './infra/jobs.ts'
export { RuntimeWorkersManager, type RuntimeWorkersOptions } from './infra/workers.ts'
export { createPluginOutboundHttp, fetchPublicHttp, publicHttpUrl } from './infra/http.ts'
