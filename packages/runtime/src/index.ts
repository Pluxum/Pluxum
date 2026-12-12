export {
	registerSharedModuleHooks,
	resolveHostSharedModules,
	type RegisterSharedModuleHooksOptions,
	type SharedModuleHookHandle,
} from './loader/shared-modules'
export {
	readPluginManifest,
	topoSortPlugins,
	type MigrationFileReview,
	type MissingDependencyInfo,
	type PluginTopologyDescriptor,
	type StaticPluginReview,
	type TopoSortResult,
} from './loader/manifest'
export {
	PluxumRuntime,
	type PluginStatus,
	type PluxumRuntimeOptions,
	type RegisteredPluginRecord,
	type RegisterPluginOptions,
} from './lifecycle/container'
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
} from './secrets/jwe'
export {
	scanDestructiveSql,
	sha256Hex,
	type DestructiveSqlFinding,
	type DestructiveSqlKind,
} from './migrate/sql-safety'
