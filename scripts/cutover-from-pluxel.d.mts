export interface DiscoveredBaseline {
	readonly pluginId: string
	readonly schemaName: string
	readonly filename: string
	readonly path: string
	readonly sql: string
	readonly sha256: string
}

export interface DiscoveredPlugins {
	readonly byId: Map<string, unknown>
	readonly byPackageName: Map<string, unknown>
	readonly directories: Set<string>
}

export function splitSqlStatements(sql: string): string[]
export function rewriteBaselineSchema(
	sql: string,
	targetSchema: string,
	scratchSchema: string,
): string
export function computePluxelVaultNamespaceKey(nodeAddress: unknown): string
export function discoverPlugins(repoRoot?: string): Promise<DiscoveredPlugins>
export function mapPluxelIdentity(
	ownerId: string,
	discovered: DiscoveredPlugins,
): Record<string, unknown>
export function parseSuperJson(text: string): Record<string, unknown>
export function readPluxelVaultSecrets(
	vaultDir: string,
	knownOwners: readonly { ownerId: string; address: unknown }[],
	deployIdentity?: string,
): Promise<{
	present: boolean
	secrets: Array<{
		namespace: string
		subNamespace: string | null
		ownerId: string
		entries: Record<string, unknown>
	}>
	skippedRetired: Array<{ namespace: string; ownerId: string; keys: string[] }>
	unknownNamespaces: Array<{ namespace: string; keys: string[] }>
}>
export function introspectSchemaStructure(
	executor: { query(sql: string, params?: readonly unknown[]): Promise<{ rows: unknown[] }> },
	schemaName: string,
	options?: { ignoreOutboxTriggers?: boolean; extraNormalizeSchemas?: string[] },
): Promise<Record<string, unknown>>
export function diffSchemaStructures(
	actual: Record<string, unknown>,
	expected: Record<string, unknown>,
): string[]
export function migrateVaultSecrets(
	vaultResult: {
		secrets: Array<{
			namespace: string
			subNamespace: string | null
			ownerId: string
			entries: Record<string, unknown>
		}>
	},
	discovered: DiscoveredPlugins,
): {
	migratedSecrets: Array<{ pluginId: string; secretKey: string; plaintext: string }>
	retiredSecrets: Array<{ ownerId: string; reason: string; keys: string[] }>
	skippedSecrets: Array<{ ownerId: string; action: string; keys: string[] }>
}
export function buildMigratedConfigs(
	rawPluginConfigs: readonly unknown[],
	discovered: DiscoveredPlugins,
	env?: Record<string, string | undefined>,
): {
	configs: Map<string, Record<string, unknown>>
	warnings: string[]
	retiredConfigs: Array<{ ownerId: string; reason: string; keys: string[] }>
	unknownConfigs: Array<{ ownerId: string; keys: string[] }>
}
