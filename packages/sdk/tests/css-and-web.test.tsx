// @vitest-environment happy-dom
import { act, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vitest'
import { validatePluginCss } from '../src/build'
import {
	defineWebPlugin,
	PluginSlot,
	useForum,
	usePluginConfig,
	WebPluginProvider,
} from '../src/web'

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

function BrokenBanner() {
	throw new Error('boom from broken slot')
}

function HealthyBanner() {
	const forum = useForum()
	const cfg = usePluginConfig('healthy')
	const greeting = typeof cfg?.greeting === 'string' ? cfg.greeting : ''
	return (
		<span>
			site={String(forum.siteName)} greeting={greeting}
		</span>
	)
}

describe('@pluxum/sdk/web slot runtime and ErrorBoundary isolation', () => {
	it('provides forum/config hooks and isolates failing slot components', () => {
		const broken = defineWebPlugin({ slots: { 'home.banner': BrokenBanner } })
		const healthy = defineWebPlugin({ slots: { 'home.banner': HealthyBanner } })

		const container = document.createElement('div')
		document.body.append(container)
		const root = createRoot(container)
		try {
			act(() => {
				root.render(
					<WebPluginProvider
						value={{
							epoch: 2,
							plugins: [
								{ id: 'broken', spec: broken },
								{ id: 'healthy', spec: healthy },
							],
							pluginConfigs: { healthy: { greeting: 'hello-world' } },
							forum: { siteName: 'Pluxum' },
						}}
					>
						<PluginSlot name="home.banner" />
					</WebPluginProvider>,
				)
			})
			expect(container.innerHTML).toContain('data-plugin-error="broken"')
			expect(container.innerHTML).toContain('site=Pluxum greeting=hello-world')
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

function ConfigProbe(props: { readonly id: string }) {
	const cfg = usePluginConfig(props.id)
	return <span>cfg={cfg === undefined ? 'none' : JSON.stringify(cfg)}</span>
}

function render(element: ReactElement): string {
	const container = document.createElement('div')
	document.body.append(container)
	const root = createRoot(container)
	try {
		act(() => {
			root.render(element)
		})
		return container.innerHTML
	} finally {
		act(() => {
			root.unmount()
		})
		container.remove()
	}
}

describe('@pluxum/sdk/web P3 hook and slot fixes', () => {
	it('usePluginConfig ignores prototype keys', () => {
		const value = {
			epoch: 1,
			plugins: [],
			pluginConfigs: { real: { a: 1 } },
			forum: {},
		}
		for (const key of ['toString', '__proto__', 'constructor', 'hasOwnProperty']) {
			expect(
				render(
					<WebPluginProvider value={value}>
						<ConfigProbe id={key} />
					</WebPluginProvider>,
				),
			).toContain('cfg=none')
		}
		expect(
			render(
				<WebPluginProvider value={value}>
					<ConfigProbe id="real" />
				</WebPluginProvider>,
			),
		).toContain('cfg={"a":1}')
	})

	it('PluginSlot renders nothing when no plugin fills the slot', () => {
		const other = defineWebPlugin({ slots: { 'home.banner': () => <b>x</b> } })
		const html = render(
			<WebPluginProvider
				value={{ epoch: 1, plugins: [{ id: 'other', spec: other }], pluginConfigs: {}, forum: {} }}
			>
				<PluginSlot name="thread.footer" />
			</WebPluginProvider>,
		)
		expect(html).toBe('')
		const filled = render(
			<WebPluginProvider
				value={{ epoch: 1, plugins: [{ id: 'other', spec: other }], pluginConfigs: {}, forum: {} }}
			>
				<PluginSlot name="home.banner" />
			</WebPluginProvider>,
		)
		expect(filled).toContain('data-plugin-slot="home.banner"')
	})
})
