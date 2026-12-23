// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vitest'
import { validatePluginCss } from '../src/build'
import { defineWebPlugin, PluginErrorBoundary } from '../src/web'

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)

describe('@pluxum/sdk/build CSS isolation validation (P0.7)', () => {
	it('accepts @layer plugin rules using host CSS variables', () => {
		const validCss = `
@layer plugin {
	.pluxum-hello-ext-banner {
		border: 2px solid var(--c-accent);
		background: var(--c-panel);
	}
	@media (min-width: 768px) {
		.pluxum-hello-ext-banner .card-title {
			color: var(--c-text-strong);
		}
	}
}
`
		expect(validatePluginCss(validCss)).toEqual([])
	})

	it('rejects Tailwind preflight, unlayered rules, and bare global selectors', () => {
		const preflightCss = `
/* tailwindcss preflight */
*, ::before, ::after { box-sizing: border-box; }
body { margin: 0; }
`
		const issues = validatePluginCss(preflightCss)
		expect(issues.some((issue) => issue.kind === 'preflight')).toBe(true)
		expect(issues.some((issue) => issue.kind === 'unlayered')).toBe(true)
		expect(issues.some((issue) => issue.kind === 'global-selector')).toBe(true)

		const layeredBodyCss = `@layer plugin { body { background: red; } :root { --x: 1; } }`
		const globalIssues = validatePluginCss(layeredBodyCss)
		expect(globalIssues.map((issue) => issue.kind)).toEqual(['global-selector', 'global-selector'])
	})
})

function BrokenBanner(): ReactNode {
	throw new Error('boom from broken slot')
}

function HealthyBanner() {
	return <span>healthy-banner</span>
}

describe('@pluxum/sdk/web PluginErrorBoundary isolation', () => {
	it('isolates failing components so healthy siblings continue rendering', () => {
		const spec = defineWebPlugin({ slots: { 'home.banner': HealthyBanner } })
		expect(Object.isFrozen(spec)).toBe(true)

		const container = document.createElement('div')
		document.body.append(container)
		const root = createRoot(container)
		try {
			act(() => {
				root.render(
					<div>
						<PluginErrorBoundary pluginId="broken">
							<BrokenBanner />
						</PluginErrorBoundary>
						<PluginErrorBoundary pluginId="healthy">
							<HealthyBanner />
						</PluginErrorBoundary>
					</div>,
				)
			})
			expect(container.innerHTML).toContain('data-plugin-error="broken"')
			expect(container.innerHTML).toContain('healthy-banner')
		} finally {
			act(() => {
				root.unmount()
			})
			container.remove()
		}
	})
})

describe('@pluxum/sdk/build CSS validator hardening (P3)', () => {
	it('keeps comment markers inside quoted strings from hiding rules', () => {
		const css = `@layer plugin { .a::before { content: "/*"; } }\nbody { color: red; }\n.b::after { content: "*/"; }`
		const issues = validatePluginCss(css)
		expect(issues.some((issue) => issue.snippet === 'body')).toBe(true)
		expect(issues.filter((issue) => issue.kind === 'unlayered').map((i) => i.snippet)).toEqual([
			'body',
			'.b::after',
		])
		expect(validatePluginCss(`@layer plugin { .a::before { content: "/* x */"; } }`)).toEqual([])
		// Real comments are still stripped, including one that mentions body {}.
		expect(validatePluginCss(`/* body { } */ @layer plugin { .x { color: red; } }`)).toEqual([])
	})

	it('only allows @import with a standalone trailing reference modifier', () => {
		expect(validatePluginCss(`@import "tw-host.css" reference;`)).toEqual([])
		expect(validatePluginCss(`@import url("host.css") reference;`)).toEqual([])
		expect(validatePluginCss(`@import url(host.css) reference;`)).toEqual([])
		for (const bad of [
			`@import url("https://evil.com/reference.css");`,
			`@import "reference.css";`,
			`@import "a.css" layer(reference);`,
			`@import "a.css" reference screen;`,
			`@import 'https://evil.com/x.css' /* reference */;`,
			`@import "a.css"`,
		]) {
			const kinds = validatePluginCss(bad).map((issue) => issue.kind)
			expect({ bad, kinds }).toEqual({ bad, kinds: ['unlayered'] })
		}
		// An @import nested in a layer is checked too.
		expect(validatePluginCss(`@layer plugin { @import url("x.css"); }`)).toHaveLength(1)
	})

	it('validates selectors inside nested @layer blocks and rejects lookalike layers', () => {
		const nested = validatePluginCss(`@layer plugin { @layer inner { body { margin: 0; } } }`)
		expect(nested.map((issue) => issue.kind)).toEqual(['global-selector'])
		const deep = validatePluginCss(
			`@layer plugin { @layer a { @starting-style { html { opacity: 0; } } } }`,
		)
		expect(deep.map((issue) => issue.kind)).toEqual(['global-selector'])
		expect(validatePluginCss(`@layer plugin.cards { .card { color: red; } }`)).toEqual([])
		const lookalike = validatePluginCss(`@layer plugin-evil { .x { color: red; } }`)
		expect(lookalike.map((issue) => issue.kind)).toEqual(['unlayered'])
		// Keyframe selectors are not style rules.
		expect(
			validatePluginCss(
				`@layer plugin { @keyframes spin { from { opacity: 0 } to { opacity: 1 } } }`,
			),
		).toEqual([])
	})

	it('catches html/body hidden inside :is() / :where()', () => {
		for (const selector of [
			':is(html, body)',
			':where(body)',
			':is(.x, :where(html))',
			':is(body) .x',
		]) {
			const issues = validatePluginCss(`@layer plugin { ${selector} { color: red; } }`)
			const kinds = issues.map((issue) => issue.kind)
			expect({ selector, kinds }).toEqual({ selector, kinds: ['global-selector'] })
			expect(issues[0]?.snippet).toBe(selector)
		}
		expect(
			validatePluginCss(`@layer plugin { :where(.card, .panel) .title { color: red; } }`),
		).toEqual([])
		expect(validatePluginCss(`@layer plugin { .card:is(.a, .b) { color: red; } }`)).toEqual([])
	})
})
