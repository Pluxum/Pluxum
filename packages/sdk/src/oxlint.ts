import { dirname, resolve } from 'node:path'

export type OxRange = readonly [number, number]

export interface OxNode {
	readonly type: string
	readonly range?: OxRange
}

export interface OxDiagnostic {
	readonly node?: OxNode
	readonly message?: string
	readonly messageId?: string
	readonly data?: Readonly<Record<string, string | number | boolean>>
}

export interface OxRuleMeta {
	readonly type?: 'problem' | 'suggestion' | 'layout'
	readonly docs?: {
		readonly description?: string
	}
	readonly messages?: Readonly<Record<string, string>>
}

export interface OxRuleContext {
	readonly id: string
	readonly filename: string
	readonly physicalFilename?: string
	readonly cwd: string
	report(diagnostic: OxDiagnostic): void
}

export type OxVisitor = Readonly<Record<string, ((node: OxNode) => void) | undefined>>

export interface OxRule {
	readonly meta?: OxRuleMeta
	create(context: OxRuleContext): OxVisitor
}

export interface OxPlugin {
	readonly meta: {
		readonly name: string
	}
	readonly rules: Readonly<Record<string, OxRule>>
}

export const PLUXUM_OXLINT_PLUGIN_NAME = 'pluxum' as const
export const PLUXUM_OXLINT_PACKAGE_SPECIFIER = '@pluxum/sdk/oxlint' as const

const CORE_PLATFORM_PACKAGES = new Set(['sdk', 'runtime', 'domain', 'ui', 'host'])

function normalizePosix(value: string): string {
	return value.replaceAll('\\', '/')
}

function pluginIdOfFile(filename: string): string | undefined {
	const normalized = normalizePosix(filename)
	const match = normalized.match(/(?:^|\/)plugins\/([^/]+)\//)
	return match?.[1]
}

function isDatabaseSpecifier(targetPath: string): boolean {
	return /(?:^|\/)database(?:\.[cm]?[jt]s)?$/.test(targetPath)
}

interface CrossPluginClassification {
	readonly kind: 'database' | 'internal'
	readonly targetPlugin: string
	readonly specifier: string
}

function classifyCrossPluginImport(
	currentFile: string,
	currentPlugin: string,
	specifier: string,
): CrossPluginClassification | undefined {
	if (specifier.startsWith('.')) {
		const resolved = normalizePosix(resolve(dirname(currentFile), specifier))
		const match = resolved.match(/(?:^|\/)plugins\/([^/]+)\/(.*)$/)
		const targetPlugin = match?.[1]
		const subpath = match?.[2] ?? ''
		if (targetPlugin && targetPlugin !== currentPlugin) {
			return {
				kind: isDatabaseSpecifier(subpath) ? 'database' : 'internal',
				targetPlugin,
				specifier,
			}
		}
		return undefined
	}

	const pluxumPkg = specifier.match(/^@pluxum\/([^/]+)(?:\/(.*))?$/)
	if (pluxumPkg) {
		const pkgName = pluxumPkg[1]
		const subpath = pluxumPkg[2]
		if (!pkgName || CORE_PLATFORM_PACKAGES.has(pkgName) || pkgName === currentPlugin) {
			return undefined
		}
		if (subpath === undefined || subpath === 'types') return undefined
		return {
			kind: isDatabaseSpecifier(subpath) ? 'database' : 'internal',
			targetPlugin: pkgName,
			specifier,
		}
	}

	const externalPkg = specifier.match(/^(?:@[^/]+\/)?pluxum-plugin-([^/]+)(?:\/(.*))?$/)
	if (externalPkg) {
		const targetPlugin = externalPkg[1]
		const subpath = externalPkg[2]
		if (!targetPlugin || targetPlugin === currentPlugin) return undefined
		if (subpath === undefined || subpath === 'types') return undefined
		return {
			kind: isDatabaseSpecifier(subpath) ? 'database' : 'internal',
			targetPlugin,
			specifier,
		}
	}

	return undefined
}

function isOxNode(value: unknown): value is OxNode {
	return (
		typeof value === 'object' &&
		value !== null &&
		'type' in value &&
		typeof Reflect.get(value, 'type') === 'string'
	)
}

function sourceOfImportNode(node: OxNode): OxNode | undefined {
	const source: unknown = Reflect.get(node, 'source')
	return isOxNode(source) ? source : undefined
}

function literalSpecifier(node: OxNode | undefined): string | undefined {
	if (!node) return undefined
	const value: unknown = Reflect.get(node, 'value')
	if (node.type === 'Literal' && typeof value === 'string') return value
	return undefined
}

function createCrossPluginVisitor(
	context: OxRuleContext,
	targetKind: 'database' | 'internal',
	messageId: string,
): OxVisitor {
	const filename = context.physicalFilename || context.filename
	const currentPlugin = pluginIdOfFile(filename)
	if (!currentPlugin) return {}

	const check = (sourceNode: OxNode | undefined): void => {
		const specifier = literalSpecifier(sourceNode)
		if (!specifier) return
		const finding = classifyCrossPluginImport(filename, currentPlugin, specifier)
		if (!finding || finding.kind !== targetKind) return
		context.report({
			node: sourceNode,
			messageId,
			data: {
				currentPlugin,
				targetPlugin: finding.targetPlugin,
				specifier: finding.specifier,
			},
		})
	}

	return {
		ImportDeclaration(node) {
			check(sourceOfImportNode(node))
		},
		ExportNamedDeclaration(node) {
			check(sourceOfImportNode(node))
		},
		ExportAllDeclaration(node) {
			check(sourceOfImportNode(node))
		},
		ImportExpression(node) {
			check(sourceOfImportNode(node))
		},
	}
}

export const pluxumOxlintRules: Readonly<Record<string, OxRule>> = {
	'no-cross-plugin-internal-import': {
		meta: {
			type: 'problem',
			docs: {
				description:
					'Disallow importing internal files from another plugin; use the package root or /types subpath instead.',
			},
			messages: {
				crossInternal:
					'Plugin "{{currentPlugin}}" must not import internal module "{{specifier}}" from plugin "{{targetPlugin}}". Import the root entry or "/types" instead.',
			},
		},
		create(context) {
			return createCrossPluginVisitor(context, 'internal', 'crossInternal')
		},
	},
	'no-cross-plugin-database-import': {
		meta: {
			type: 'problem',
			docs: {
				description:
					'Disallow importing another plugin’s database schema/tables; query cross-plugin data via injected services.',
			},
			messages: {
				crossDatabase:
					'Plugin "{{currentPlugin}}" must not import database module "{{specifier}}" from plugin "{{targetPlugin}}". Use injected services instead.',
			},
		},
		create(context) {
			return createCrossPluginVisitor(context, 'database', 'crossDatabase')
		},
	},
}

const pluxumOxlintPlugin: OxPlugin = {
	meta: { name: PLUXUM_OXLINT_PLUGIN_NAME },
	rules: pluxumOxlintRules,
}

export default pluxumOxlintPlugin

export function createPluxumOxlintPluginEntry(
	specifier: string = PLUXUM_OXLINT_PACKAGE_SPECIFIER,
): Readonly<{ name: string; specifier: string }> {
	return { name: PLUXUM_OXLINT_PLUGIN_NAME, specifier }
}

export const pluxumOxlintRuleConfig: Readonly<{
	'pluxum/no-cross-plugin-internal-import': 'error'
	'pluxum/no-cross-plugin-database-import': 'error'
}> = {
	'pluxum/no-cross-plugin-internal-import': 'error',
	'pluxum/no-cross-plugin-database-import': 'error',
}
