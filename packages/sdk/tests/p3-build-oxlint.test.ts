import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BACKEND_SHARED_MODULES } from '../src/index'
import {
	createPluginPackageConfig,
	createPluginPackConfig,
	type PackOutputBundleItem,
	type PackPluginContext,
	pluxumPackPlugin,
} from '../src/build'
import { pluxumOxlintRules, type OxDiagnostic, type OxNode } from '../src/oxlint'
import { FRONTEND_SHARED_MODULES } from '../src/shared-modules'

class PackError extends Error {}

const packContext: PackPluginContext = {
	error(message: string): never {
		throw new PackError(message)
	},
	warn() {},
}

function runGenerateBundle(bundle: Record<string, PackOutputBundleItem>, validateCss?: boolean) {
	const plugin = pluxumPackPlugin({ writePackageJson: false, validateCss })
	return () => plugin.generateBundle?.call(packContext, {}, bundle)
}

describe('FRONTEND_SHARED_MODULES (P3)', () => {
	it('shares react/jsx-dev-runtime with the host, once', () => {
		expect(FRONTEND_SHARED_MODULES).toContain('react/jsx-dev-runtime')
		expect(new Set(FRONTEND_SHARED_MODULES).size).toBe(FRONTEND_SHARED_MODULES.length)
	})
})

describe('createPluginPackageConfig (P4)', () => {
	it('builds the files the host looks for and bundles all but the shared modules', () => {
		const [server, web] = createPluginPackageConfig({ web: 'src/web.tsx', locales: 'locales' })
		expect(server).toMatchObject({
			entry: { server: 'src/index.ts' },
			outDir: 'dist',
			deps: { neverBundle: [...BACKEND_SHARED_MODULES], alwaysBundle: [/./] },
			copy: [{ from: 'locales/*.json', to: 'dist/locales' }],
		})
		expect(web).toMatchObject({
			entry: { client: 'src/web.tsx' },
			outDir: 'dist/web',
			deps: { neverBundle: [...FRONTEND_SHARED_MODULES], alwaysBundle: [/./] },
		})
		// Shared modules are downloaded whole; one icon must not cost the visitor all of them.
		expect(FRONTEND_SHARED_MODULES).not.toContain('lucide-react')
		expect(createPluginPackageConfig()).toHaveLength(1)
		expect(() => createPluginPackageConfig({ style: 'a.css' })).toThrow('needs a `web` entry')
	})
})

describe('createPluginPackConfig (P3)', () => {
	it('keeps backend-only packages on the backend shared list', () => {
		const config = createPluginPackConfig({ neverBundle: ['@pluxum/core'] })
		expect(config.entry).toEqual({ index: 'src/index.ts' })
		expect(config.deps.neverBundle).toEqual([...BACKEND_SHARED_MODULES, 'zod', '@pluxum/core'])
		expect(config.deps.neverBundle).not.toContain('react')
	})

	it('keeps frontend shared modules external when a web entry is built', () => {
		for (const config of [
			createPluginPackConfig({ entry: { web: 'src/web.tsx' } }),
			createPluginPackConfig({ entry: { client: 'src/web.ts' } }),
			createPluginPackConfig({ web: true }),
		]) {
			for (const specifier of FRONTEND_SHARED_MODULES) {
				expect(config.deps.neverBundle).toContain(specifier)
			}
			for (const specifier of BACKEND_SHARED_MODULES) {
				expect(config.deps.neverBundle).toContain(specifier)
			}
			expect(new Set(config.deps.neverBundle).size).toBe(config.deps.neverBundle.length)
		}
		expect(
			createPluginPackConfig({ entry: { web: 'src/web.tsx' }, web: false }).deps.neverBundle,
		).not.toContain('react')
	})

	it('fails the pack when a web build bundles React instead of sharing it', () => {
		const [plugin] = createPluginPackConfig({ web: true }).plugins
		const bundle: Record<string, PackOutputBundleItem> = {
			'web.js': {
				type: 'chunk',
				fileName: 'web.js',
				moduleIds: ['/repo/node_modules/react/index.js'],
			},
		}
		expect(() => plugin?.generateBundle?.call(packContext, {}, bundle)).toThrow(
			/shared host module "react" must remain external/,
		)
	})
})

describe('pluxumPackPlugin CSS validation (P3)', () => {
	it('fails the build on an invalid emitted CSS asset', () => {
		const bad = runGenerateBundle({
			'web.css': { type: 'asset', fileName: 'web.css', source: 'body { margin: 0 }' },
		})
		expect(bad).toThrow(PackError)
		expect(bad).toThrow(/plugin CSS "web.css" failed isolation checks[\s\S]*\[unlayered\]/)

		const bytes = runGenerateBundle({
			'web.css': {
				type: 'asset',
				fileName: 'web.css',
				source: new TextEncoder().encode('@layer plugin { :where(body) { color: red } }'),
			},
		})
		expect(bytes).toThrow(/\[global-selector\]/)
	})

	it('accepts valid CSS, ignores non-CSS assets, and can be turned off', () => {
		expect(
			runGenerateBundle({
				'web.css': {
					type: 'asset',
					fileName: 'web.css',
					source: '@layer plugin { .a { color: red } }',
				},
				'notes.txt': { type: 'asset', fileName: 'notes.txt', source: 'body { margin: 0 }' },
			}),
		).not.toThrow()
		expect(
			runGenerateBundle(
				{ 'web.css': { type: 'asset', fileName: 'web.css', source: 'body { margin: 0 }' } },
				false,
			),
		).not.toThrow()
	})
})

function literal(value: string): OxNode {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- minimal ESTree fixture
	return { type: 'Literal', value } as OxNode
}

function requireCall(arg: OxNode, calleeName = 'require'): OxNode {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- minimal ESTree fixture
	return {
		type: 'CallExpression',
		callee: { type: 'Identifier', name: calleeName },
		arguments: [arg],
	} as OxNode
}

function lintCalls(ruleName: string, nodes: readonly OxNode[]): OxDiagnostic[] {
	const rule = pluxumOxlintRules[ruleName]
	if (!rule) throw new Error(`missing rule ${ruleName}`)
	const reports: OxDiagnostic[] = []
	const visitor = rule.create({
		id: `pluxum/${ruleName}`,
		filename: resolve('/repo/plugins/alpha/src/index.ts'),
		cwd: '/repo',
		report: (diagnostic) => reports.push(diagnostic),
	})
	for (const node of nodes) visitor.CallExpression?.(node)
	return reports
}

const template = (text: string): OxNode =>
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- minimal ESTree fixture
	({
		type: 'TemplateLiteral',
		expressions: [],
		quasis: [{ type: 'TemplateElement', value: { raw: text, cooked: text } }],
	}) as OxNode

describe('Oxlint cross-plugin isolation for CommonJS require (P3)', () => {
	it('reports require() of another plugin internal module', () => {
		const reports = lintCalls('no-cross-plugin-internal-import', [
			requireCall(literal('../../beta/src/secret')),
			requireCall(literal('@pluxum/beta/src/internal')),
			requireCall(template('@pluxum/beta/src/other')),
			requireCall(literal('@pluxum/beta/types')),
			requireCall(literal('@pluxum/beta')),
			requireCall(literal('./local')),
			requireCall(literal('../../beta/src/database')),
		])
		expect(reports.map((report) => report.data?.specifier)).toEqual([
			'../../beta/src/secret',
			'@pluxum/beta/src/internal',
			'@pluxum/beta/src/other',
		])
		expect(reports.every((report) => report.messageId === 'crossInternal')).toBe(true)
	})

	it('reports require() of another plugin database module', () => {
		const reports = lintCalls('no-cross-plugin-database-import', [
			requireCall(literal('../../beta/src/database')),
			requireCall(literal('@pluxum/beta/database')),
			requireCall(literal('../../beta/src/secret')),
		])
		expect(reports.map((report) => report.data?.specifier)).toEqual([
			'../../beta/src/database',
			'@pluxum/beta/database',
		])
		expect(reports[0]?.data?.targetPlugin).toBe('beta')
	})

	it('ignores dynamic or non-require calls', () => {
		const dynamic: OxNode = { type: 'TemplateLiteral' }
		const reports = lintCalls('no-cross-plugin-internal-import', [
			requireCall(literal('../../beta/src/secret'), 'load'),
			requireCall(dynamic),
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- minimal ESTree fixture
			{
				type: 'CallExpression',
				callee: { type: 'Identifier', name: 'require' },
				arguments: [],
			} as OxNode,
			requireCall(
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- minimal ESTree fixture
				{
					type: 'TemplateLiteral',
					expressions: [{ type: 'Identifier', name: 'x' }],
					quasis: [],
				} as OxNode,
			),
		])
		expect(reports).toEqual([])
	})
})
