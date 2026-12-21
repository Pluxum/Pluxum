// Replaceable host components (`REPLACEABLE_COMPONENTS` in `@pluxum/sdk/web`): a running extension
// may swap the built-in implementation at its render point through `WebPluginSpec.replace`.
import type { MetaDto } from '@pluxum/domain'
import {
	PluginErrorBoundary,
	type ReplaceableComponent,
	type ReplaceableComponentProps,
	type ReplacementComponent,
} from '@pluxum/sdk/web'
import { createElement, Suspense, type ComponentType, type ReactNode } from 'react'
import { useRouteLoaderData } from 'react-router'

import type { loader as rootLoader } from '../root'
import { webPluginSpec } from './web-plugins'

/** The replacement chosen for a component, and the other running extensions that also offered one. */
export type PickedReplacement<K extends ReplaceableComponent> = Readonly<{
	extId: string
	component: ReplacementComponent<K>
	/** Extension IDs that lost the choice, in the order they sort. */
	overridden: readonly string[]
}>

/**
 * The replacement of component `name` among the running extensions (`/meta` `extensions`).
 *
 * Several extensions may replace the same component. Until the site owner can choose (the admin
 * pages are P4), the rule is deterministic: the extension ID that sorts first wins, compared by
 * code unit so every server and browser agrees. The others are named in `overridden`.
 */
export function pickReplacement<K extends ReplaceableComponent>(
	name: K,
	running: readonly string[] | undefined,
): PickedReplacement<K> | undefined {
	if (running === undefined || running.length === 0) return undefined
	const offered: Array<readonly [string, ReplacementComponent<K>]> = []
	for (const extId of new Set(running)) {
		const component = webPluginSpec(extId)?.replace?.[name]
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `replace` types each entry by its own name
		if (typeof component === 'function') offered.push([extId, component])
	}
	if (offered.length === 0) return undefined
	offered.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
	const [[extId, component], ...rest] = offered
	return { extId, component, overridden: rest.map(([id]) => id) }
}

const warned = new Set<string>()

/** Names a conflict once per process (server log) or page (development console). */
function warnConflict(
	name: ReplaceableComponent,
	picked: Readonly<{ extId: string; overridden: readonly string[] }>,
) {
	if (picked.overridden.length === 0) return
	if (typeof window !== 'undefined' && !import.meta.env.DEV) return
	const key = `${name}:${picked.extId}:${picked.overridden.join(',')}`
	if (warned.has(key)) return
	warned.add(key)
	console.warn(
		`[pluxum] ${picked.overridden.length + 1} extensions replace "${name}": using "${picked.extId}" ` +
			`(first by extension ID), ignoring ${picked.overridden.map((id) => `"${id}"`).join(', ')}. ` +
			'The site owner will be able to choose in the admin pages.',
	)
}

/** Test hook: forgets which conflicts were already named. */
export function resetReplaceableWarnings(): void {
	warned.clear()
}

/**
 * Wraps the built-in implementation of `name`. The result renders the replacement of the first
 * running extension that has one, inside that extension's error boundary, handing it `Default`;
 * with none, or when the replacement throws, it renders `Default` itself.
 */
export function Replaceable<K extends ReplaceableComponent>(
	name: K,
	Default: ComponentType<ReplaceableComponentProps[K]>,
): (props: ReplaceableComponentProps[K]) => ReactNode {
	function ReplaceableComponent(props: ReplaceableComponentProps[K]) {
		const meta: Pick<MetaDto, 'extensions'> | null | undefined =
			useRouteLoaderData<typeof rootLoader>('root')?.meta
		const picked = pickReplacement(name, meta?.extensions)
		if (picked === undefined) return <Default {...props} />
		warnConflict(name, picked)
		// A generic spread cannot prove the `Attributes` part of the props; the types above pin the rest.
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `picked.component` takes `props` plus `Default`
		const Replacement = picked.component as unknown as ComponentType<Record<string, unknown>>
		return (
			<PluginErrorBoundary pluginId={picked.extId} fallback={<Default {...props} />}>
				{/* Error boundaries do nothing on the server; there Suspense contains a throw. */}
				<Suspense fallback={<Default {...props} />}>
					{createElement(Replacement, { ...props, Default })}
				</Suspense>
			</PluginErrorBoundary>
		)
	}
	ReplaceableComponent.displayName = `Replaceable(${name})`
	return ReplaceableComponent
}
