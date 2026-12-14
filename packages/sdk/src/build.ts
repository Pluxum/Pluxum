import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parseSync } from 'oxc-parser'
import { BACKEND_SHARED_MODULES, PLUGIN_ID_RE } from './index.ts'

export interface ExtractedPluginMeta {
	readonly id: string
	readonly inject: readonly string[]
	readonly optional: readonly string[]
	readonly provides: string | null
	readonly hasDatabase: boolean
	readonly hasConfig: boolean
}

export interface PluxumPackPluginOptions {
	readonly entryFile?: string
	readonly packageJsonPath?: string
	readonly writePackageJson?: boolean
	readonly sharedModules?: readonly string[]
	readonly allowBundledShared?: boolean
	readonly allowNativeAddons?: boolean
}

export interface PackPluginContext {
	error(message: string): never
	warn(message: string): void
}

export interface PackOutputBundleItem {
	readonly type: string
	readonly fileName: string
	readonly moduleIds?: readonly string[]
	readonly modules?: Readonly<Record<string, unknown>>
}

export interface PackHookPlugin {
	readonly name: string
	buildStart?(this: PackPluginContext, options: { input?: unknown }): void | Promise<void>
	resolveId?(
		this: PackPluginContext,
		source: string,
		importer?: string,
	): void | null | undefined | Promise<void | null | undefined>
	load?(this: PackPluginContext, id: string): void | null | undefined
	generateBundle?(
		this: PackPluginContext,
		outputOptions: { dir?: string },
		bundle: Readonly<Record<string, PackOutputBundleItem>>,
	): void | Promise<void>
	writeBundle?(this: PackPluginContext): void | Promise<void>
}

interface AstNode {
	readonly type: string
	readonly [key: string]: unknown
}

function isAstNode(value: unknown): value is AstNode {
	return (
		typeof value === 'object' && value !== null && 'type' in value && typeof value.type === 'string'
	)
}

function unwrapExpression(node: AstNode): AstNode {
	let current = node
	while (
		current.type === 'ParenthesizedExpression' ||
		current.type === 'TSAsExpression' ||
		current.type === 'TSSatisfiesExpression' ||
		current.type === 'TSTypeAssertion' ||
		current.type === 'TSNonNullExpression'
	) {
		const inner = current.expression
		if (!isAstNode(inner)) break
		current = inner
	}
	return current
}

function readStaticString(node: AstNode): string | undefined {
	const target = unwrapExpression(node)
	if (target.type === 'Literal' && typeof target.value === 'string') {
		return target.value
	}
	if (target.type === 'TemplateLiteral') {
		const expressions = Array.isArray(target.expressions) ? target.expressions : []
		const quasis = Array.isArray(target.quasis) ? target.quasis : []
		if (expressions.length === 0 && quasis.length === 1 && isAstNode(quasis[0])) {
			const value = quasis[0].value
			if (typeof value === 'object' && value !== null && 'cooked' in value) {
				return typeof value.cooked === 'string' ? value.cooked : undefined
			}
		}
	}
	return undefined
}

function readStringArray(node: AstNode, fieldName: string): string[] {
	const target = unwrapExpression(node)
	if (target.type !== 'ArrayExpression' || !Array.isArray(target.elements)) {
		throw new TypeError(`definePlugin().${fieldName} must be a static array literal of strings`)
	}
	const result: string[] = []
	for (const element of target.elements) {
		if (!isAstNode(element)) {
			throw new TypeError(`definePlugin().${fieldName} must not contain holes or spreads`)
		}
		const text = readStaticString(element)
		if (text === undefined) {
			throw new TypeError(
				`definePlugin().${fieldName} entries must be static string literals (found ${element.type})`,
			)
		}
		result.push(text)
	}
	return result
}

function propertyKeyName(prop: AstNode): string | undefined {
	if (prop.computed === true) return undefined
	const key = prop.key
	if (!isAstNode(key)) return undefined
	if (key.type === 'Identifier' && typeof key.name === 'string') return key.name
	if (key.type === 'Literal' && typeof key.value === 'string') return key.value
	return undefined
}

function walkAst(node: unknown, visit: (node: AstNode) => void): void {
	if (Array.isArray(node)) {
		for (const item of node) walkAst(item, visit)
		return
	}
	if (!isAstNode(node)) return
	visit(node)
	for (const [key, value] of Object.entries(node)) {
		if (key === 'type' || key === 'start' || key === 'end' || key === 'loc' || key === 'range') {
			continue
		}
		if (value !== null && typeof value === 'object') {
			walkAst(value, visit)
		}
	}
}

function extractObjectMetadata(obj: AstNode, filename: string): ExtractedPluginMeta {
	const props = Array.isArray(obj.properties) ? obj.properties : []
	let id: string | undefined
	let inject: string[] = []
	let optional: string[] = []
	let provides: string | null = null
	let hasDatabase = false
	let hasConfig = false

	for (const rawProp of props) {
		if (!isAstNode(rawProp) || rawProp.type !== 'Property') {
			throw new TypeError(
				`definePlugin({...}) in "${filename}" must not use spread properties for static metadata`,
			)
		}
		const key = propertyKeyName(rawProp)
		if (!key || !isAstNode(rawProp.value)) continue

		switch (key) {
			case 'id': {
				id = readStaticString(rawProp.value)
				if (id === undefined) {
					throw new TypeError(`definePlugin().id in "${filename}" must be a static string literal`)
				}
				break
			}
			case 'inject': {
				inject = readStringArray(rawProp.value, 'inject')
				break
			}
			case 'optional': {
				optional = readStringArray(rawProp.value, 'optional')
				break
			}
			case 'provides': {
				const valueNode = unwrapExpression(rawProp.value)
				if (
					(valueNode.type === 'Literal' && valueNode.value === null) ||
					isUndefinedIdentifier(valueNode)
				) {
					provides = null
				} else {
					const str = readStaticString(valueNode)
					if (str === undefined) {
						throw new TypeError(
							`definePlugin().provides in "${filename}" must be a static string literal or null`,
						)
					}
					provides = str
				}
				break
			}
			case 'database': {
				if (!isUndefinedIdentifier(unwrapExpression(rawProp.value))) hasDatabase = true
				break
			}
			case 'config': {
				if (!isUndefinedIdentifier(unwrapExpression(rawProp.value))) hasConfig = true
				break
			}
			default:
				break
		}
	}

	if (id === undefined) {
		throw new TypeError(`definePlugin({...}) in "${filename}" is missing static "id"`)
	}
	if (!PLUGIN_ID_RE.test(id)) {
		throw new TypeError(`definePlugin().id "${id}" in "${filename}" is not a valid plugin ID`)
	}

	return {
		id,
		inject,
		optional,
		provides,
		hasDatabase,
		hasConfig,
	}
}

/**
 * Statically extracts `definePlugin({ ... })` metadata from plugin source using `oxc-parser`
 * without executing any plugin code.
 */
export function extractPluginMetadataFromSource(
	code: string,
	filename = 'server.ts',
): ExtractedPluginMeta {
	const parsed = parseSync(filename, code)
	if (parsed.errors.length > 0) {
		const message = parsed.errors.map((err) => err.message).join('; ')
		throw new SyntaxError(`Failed to parse "${filename}": ${message}`)
	}

	const localDefineNames = new Set<string>(['definePlugin'])
	const sdkNamespaces = new Set<string>()
	const calls: AstNode[] = []

	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- oxc Program AST node conforms to runtime AstNode traversal
	const program = parsed.program as unknown as AstNode
	walkAst(program, (node) => {
		if (node.type === 'ImportDeclaration' && isAstNode(node.source)) {
			const source = readStaticString(node.source)
			if (source === '@pluxum/sdk' && Array.isArray(node.specifiers)) {
				localDefineNames.clear()
				for (const spec of node.specifiers) {
					if (!isAstNode(spec)) continue
					if (
						spec.type === 'ImportSpecifier' &&
						isAstNode(spec.imported) &&
						spec.imported.name === 'definePlugin' &&
						isAstNode(spec.local) &&
						typeof spec.local.name === 'string'
					) {
						localDefineNames.add(spec.local.name)
					} else if (
						spec.type === 'ImportNamespaceSpecifier' &&
						isAstNode(spec.local) &&
						typeof spec.local.name === 'string'
					) {
						sdkNamespaces.add(spec.local.name)
					}
				}
			}
			return
		}
		if (node.type === 'CallExpression' && isAstNode(node.callee)) {
			const callee = unwrapExpression(node.callee)
			const matchesLocal =
				callee.type === 'Identifier' &&
				typeof callee.name === 'string' &&
				localDefineNames.has(callee.name)
			const matchesNamespace =
				callee.type === 'MemberExpression' &&
				isAstNode(callee.object) &&
				callee.object.type === 'Identifier' &&
				typeof callee.object.name === 'string' &&
				sdkNamespaces.has(callee.object.name) &&
				isAstNode(callee.property) &&
				callee.property.type === 'Identifier' &&
				callee.property.name === 'definePlugin'
			if (matchesLocal || matchesNamespace) {
				calls.push(node)
			}
		}
	})

	if (calls.length === 0) {
		throw new Error(`Could not find a definePlugin({...}) call in "${filename}"`)
	}
	if (calls.length > 1) {
		throw new Error(`Found multiple definePlugin({...}) calls in "${filename}"; expected one`)
	}
	const call = calls[0]
	const args = Array.isArray(call?.arguments) ? call.arguments : []
	const firstArg = args[0]
	if (!isAstNode(firstArg)) {
		throw new TypeError(`definePlugin() in "${filename}" must receive an object literal`)
	}
	const specObject = unwrapExpression(firstArg)
	if (specObject.type !== 'ObjectExpression') {
		throw new TypeError(`definePlugin() in "${filename}" must receive a static object literal`)
	}

	return extractObjectMetadata(specObject, filename)
}

function normalizePosix(path: string): string {
	return path.replaceAll('\\', '/')
}

function toPlainRecord(value: unknown): Record<string, unknown> {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
	return Object.fromEntries(Object.entries(value))
}

function resolveEntryFromInput(input: unknown, cwd: string): string | undefined {
	if (typeof input === 'string') return resolve(cwd, input)
	if (Array.isArray(input) && typeof input[0] === 'string') return resolve(cwd, input[0])
	if (input !== null && typeof input === 'object') {
		const record = toPlainRecord(input)
		if (typeof record.server === 'string') return resolve(cwd, record.server)
		if (typeof record.index === 'string') return resolve(cwd, record.index)
		const first = Object.values(record).find((v): v is string => typeof v === 'string')
		if (first) return resolve(cwd, first)
	}
	return undefined
}

function isUndefinedIdentifier(node: AstNode): boolean {
	return node.type === 'Identifier' && node.name === 'undefined'
}

function compileSharedMatchers(
	sharedModules: readonly string[],
): ReadonlyArray<{ readonly specifier: string; readonly match: (normalized: string) => boolean }> {
	// Check `@pluxum/sdk/web` before `@pluxum/sdk` so web-subpath matches aren't shadowed by the root SDK rule.
	const ordered = sharedModules.toSorted((a, b) => b.length - a.length)
	return ordered.map((specifier) => {
		const escaped = specifier.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
		const nmPattern = new RegExp(`/node_modules/${escaped}(?:/|$)`)
		if (specifier === '@pluxum/sdk/web') {
			return {
				specifier,
				match: (id) => nmPattern.test(id) || /\/packages\/sdk\/(?:src|dist)\/web\./.test(id),
			}
		}
		if (specifier === '@pluxum/sdk') {
			return {
				specifier,
				match: (id) => nmPattern.test(id) || /\/packages\/sdk\/(?:src|dist)\//.test(id),
			}
		}
		return { specifier, match: (id) => nmPattern.test(id) }
	})
}

function detectIndent(raw: string): string {
	const match = raw.match(/\n([ \t]+)"[^"]+"\s*:/)
	return match?.[1] ?? '\t'
}

/**
 * Vite+/tsdown pack plugin that:
 * 1. Extracts `definePlugin(...)` metadata via `oxc-parser` and syncs `package.json#pluxum`;
 * 2. Fails the build if shared host modules were bundled instead of kept external;
 * 3. Rejects native `.node` binary addons in plugin output.
 */
export function pluxumPackPlugin(options: PluxumPackPluginOptions = {}): PackHookPlugin {
	const {
		sharedModules = BACKEND_SHARED_MODULES,
		allowBundledShared = false,
		allowNativeAddons = false,
		writePackageJson = true,
	} = options
	const sharedMatchers = compileSharedMatchers(sharedModules)

	let extractedMeta: ExtractedPluginMeta | undefined
	const rejectNative = (ctx: PackPluginContext, ref: string): null => {
		if (!allowNativeAddons && ref.endsWith('.node')) {
			ctx.error(`pluxumPackPlugin: native .node addons are forbidden in plugins (${ref})`)
		}
		return null
	}

	return {
		name: 'pluxum-pack',

		async buildStart(inputOptions) {
			extractedMeta = undefined
			const cwd = process.cwd()
			const entryPath = options.entryFile
				? resolve(cwd, options.entryFile)
				: resolveEntryFromInput(inputOptions.input, cwd)
			if (!entryPath) {
				this.error('pluxumPackPlugin: unable to determine plugin entry file')
			}
			let code: string
			try {
				code = await readFile(entryPath, 'utf8')
			} catch (error) {
				const reason = error instanceof Error ? error.message : String(error)
				this.error(`pluxumPackPlugin: cannot read entry file "${entryPath}": ${reason}`)
			}
			try {
				extractedMeta = extractPluginMetadataFromSource(code, entryPath)
			} catch (error) {
				const reason = error instanceof Error ? error.message : String(error)
				this.error(`pluxumPackPlugin: ${reason}`)
			}
		},

		resolveId(source) {
			return rejectNative(this, source)
		},

		load(id) {
			return rejectNative(this, id)
		},

		generateBundle(_outputOptions, bundle) {
			for (const [fileName, item] of Object.entries(bundle)) {
				if (!allowNativeAddons && (fileName.endsWith('.node') || item.fileName.endsWith('.node'))) {
					this.error(`pluxumPackPlugin: native .node output asset is forbidden (${fileName})`)
				}
				const moduleIds = [...(item.moduleIds ?? []), ...Object.keys(item.modules ?? {})]
				for (const moduleId of moduleIds) {
					if (!allowNativeAddons && moduleId.endsWith('.node')) {
						this.error(`pluxumPackPlugin: native .node module is forbidden (${moduleId})`)
					}
					if (!allowBundledShared) {
						const normalized = normalizePosix(moduleId)
						const shared = sharedMatchers.find((entry) => entry.match(normalized))?.specifier
						if (shared !== undefined) {
							this.error(
								`pluxumPackPlugin: shared host module "${shared}" must remain external (neverBundle), not bundled from "${moduleId}"`,
							)
						}
					}
				}
			}
		},

		async writeBundle() {
			if (!writePackageJson || !extractedMeta) return
			const packageJsonPath = options.packageJsonPath
				? resolve(process.cwd(), options.packageJsonPath)
				: resolve(process.cwd(), 'package.json')
			const raw = await readFile(packageJsonPath, 'utf8')
			const indent = detectIndent(raw)
			const trailingNewline = raw.endsWith('\n') ? '\n' : ''
			const parsedRaw: unknown = JSON.parse(raw)
			const parsed = toPlainRecord(parsedRaw)
			const existingPluxum = toPlainRecord(parsed.pluxum)
			const existingCapabilities = toPlainRecord(existingPluxum.capabilities)

			parsed.pluxum = {
				...existingPluxum,
				id: extractedMeta.id,
				inject: [...extractedMeta.inject],
				optional: [...extractedMeta.optional],
				provides: extractedMeta.provides,
				capabilities: {
					...existingCapabilities,
					database: extractedMeta.hasDatabase,
				},
			}

			await writeFile(
				packageJsonPath,
				`${JSON.stringify(parsed, null, indent)}${trailingNewline}`,
				'utf8',
			)
		},
	}
}

export type CssValidationKind = 'preflight' | 'unlayered' | 'global-selector'

export interface CssValidationIssue {
	readonly kind: CssValidationKind
	readonly message: string
	readonly snippet: string
}

const PREFLIGHT_MARKERS: readonly RegExp[] = [
	/@import\s+(?:url\(\s*)?['"]tailwindcss(?:\/preflight)?['"]/i,
	/\*\s*,\s*::(?:before|after)\s*(?:,\s*::(?:before|after)\s*)?(?:,\s*::backdrop\s*)?\{[\s\S]*?box-sizing\s*:\s*border-box/i,
	/tailwindcss[^*]*preflight/i,
]

const FORBIDDEN_GLOBAL_SELECTOR_RE =
	/^(?:\*(?:::?(?:before|after|backdrop))?|html|body|:root|::?(?:before|after|backdrop))(?:\s|$|>|\+|~|\[|:|,)/i

function stripCssComments(css: string): string {
	return css.replaceAll(/\/\*[\s\S]*?\*\//g, '')
}

function skipQuoted(source: string, openQuoteIndex: number): number {
	const quote = source[openQuoteIndex]
	for (let idx = openQuoteIndex + 1; idx < source.length; idx++) {
		if (source[idx] === '\\') idx++
		else if (source[idx] === quote) return idx
	}
	return source.length - 1
}

function readBalancedBlock(
	source: string,
	openBraceIndex: number,
): { readonly content: string; readonly endIndex: number } {
	let depth = 0
	for (let idx = openBraceIndex; idx < source.length; idx++) {
		const ch = source[idx]
		if (ch === "'" || ch === '"') {
			idx = skipQuoted(source, idx)
			continue
		}
		if (ch === '{') {
			depth++
		} else if (ch === '}' && --depth === 0) {
			return { content: source.slice(openBraceIndex + 1, idx), endIndex: idx }
		}
	}
	return { content: source.slice(openBraceIndex + 1), endIndex: source.length - 1 }
}

function scanTopLevelCssStatements(
	css: string,
	onBlock: (prelude: string, body: string) => void,
	onAtRule: (statement: string) => void,
): void {
	let preludeStart = 0
	for (let index = 0; index < css.length; index++) {
		const ch = css[index]
		if (ch === "'" || ch === '"') {
			index = skipQuoted(css, index)
		} else if (ch === ';') {
			const stmt = css.slice(preludeStart, index).trim()
			if (stmt.startsWith('@')) onAtRule(stmt)
			preludeStart = index + 1
		} else if (ch === '{') {
			const prelude = css.slice(preludeStart, index).trim()
			const { content, endIndex } = readBalancedBlock(css, index)
			onBlock(prelude, content)
			preludeStart = endIndex + 1
			index = endIndex
		}
	}
}

function inspectPluginSelectors(selectorPrelude: string, issues: CssValidationIssue[]): void {
	for (const part of selectorPrelude.split(',')) {
		const normalized = part.replaceAll(/\s+/g, ' ').trim()
		if (!normalized) continue
		if (FORBIDDEN_GLOBAL_SELECTOR_RE.test(normalized)) {
			issues.push({
				kind: 'global-selector',
				message: `Plugin CSS must not target bare global selector "${normalized}"`,
				snippet: normalized,
			})
		}
	}
}

function scanLayeredBlock(body: string, issues: CssValidationIssue[]): void {
	scanTopLevelCssStatements(
		body,
		(prelude, innerBody) => {
			if (prelude.startsWith('@')) {
				if (/^@(?:media|supports|container|document|scope)\b/i.test(prelude)) {
					scanLayeredBlock(innerBody, issues)
				}
				return
			}
			inspectPluginSelectors(prelude, issues)
		},
		() => {},
	)
}

/**
 * Statically validates plugin CSS assets built for `@pluxum/sdk/web`.
 * Enforces `@layer plugin` wrapping and rejects Tailwind preflight or bare global selectors.
 */
export function validatePluginCss(css: string): readonly CssValidationIssue[] {
	const issues: CssValidationIssue[] = []
	for (const pattern of PREFLIGHT_MARKERS) {
		const match = css.match(pattern)
		if (match) {
			issues.push({
				kind: 'preflight',
				message: 'Plugin CSS must not bundle Tailwind preflight or base reset rules',
				snippet: match[0].slice(0, 120),
			})
		}
	}

	const stripped = stripCssComments(css)
	scanTopLevelCssStatements(
		stripped,
		(prelude, body) => {
			if (/^@layer\s+plugin\b/i.test(prelude)) {
				scanLayeredBlock(body, issues)
				return
			}
			if (/^@(?:keyframes|font-face|property)\b/i.test(prelude)) {
				return
			}
			if (prelude.startsWith('@')) {
				issues.push({
					kind: 'unlayered',
					message: `Plugin CSS at-rule "${prelude}" must live inside @layer plugin`,
					snippet: prelude.slice(0, 120),
				})
				if (/^@(?:layer|media|supports|container)\b/i.test(prelude)) {
					scanLayeredBlock(body, issues)
				}
				return
			}
			issues.push({
				kind: 'unlayered',
				message: `Plugin CSS rule "${prelude}" must be wrapped in @layer plugin`,
				snippet: prelude.slice(0, 120),
			})
			inspectPluginSelectors(prelude, issues)
		},
		(atRule) => {
			if (/^@import\b/i.test(atRule) && !/reference/i.test(atRule)) {
				issues.push({
					kind: 'unlayered',
					message: `Unscoped CSS @import is forbidden in built plugin CSS: ${atRule}`,
					snippet: atRule.slice(0, 120),
				})
			}
		},
	)

	return issues
}

export interface PluginPackConfigOptions {
	readonly entry?: Readonly<Record<string, string>>
	readonly neverBundle?: readonly string[]
}

export interface PluginPackConfig {
	readonly tsconfig: string
	readonly entry: Record<string, string>
	readonly deps: { readonly neverBundle: string[] }
	readonly plugins: PackHookPlugin[]
	readonly dts: false
	readonly format: ['esm']
	readonly sourcemap: true
	readonly clean: true
}

/** Builds the standard tsdown/vp-pack config for a Pluxum plugin package. */
export function createPluginPackConfig(options: PluginPackConfigOptions = {}): PluginPackConfig {
	return {
		tsconfig: './tsconfig.json',
		entry: { index: 'src/index.ts', ...options.entry },
		deps: {
			neverBundle: [...BACKEND_SHARED_MODULES, 'zod', ...(options.neverBundle ?? [])],
		},
		plugins: [
			pluxumPackPlugin({
				entryFile: 'src/index.ts',
				packageJsonPath: 'package.json',
				writePackageJson: false,
			}),
		],
		// Types come from `src` (package.json `types`); tsdown's dts step needs TypeScript < 7.
		dts: false,
		format: ['esm'],
		sourcemap: true,
		clean: true,
	}
}
