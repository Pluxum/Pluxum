// @vitest-environment happy-dom
import { act } from 'react'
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
