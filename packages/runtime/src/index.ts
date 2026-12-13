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
	scanDestructiveSql,
	sha256Hex,
	type DestructiveSqlFinding,
	type DestructiveSqlKind,
} from './migrate/sql-safety.ts'
