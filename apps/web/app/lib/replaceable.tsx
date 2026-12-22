// Replaceable host components (`REPLACEABLE_COMPONENTS` in `@pluxum/sdk/web`): a running extension
// may swap the built-in implementation at its render point through `WebPluginSpec.replace`.
import type { MetaDto } from '@pluxum/domain'
import {
	PluginErrorBoundary,
	REPLACEABLE_COMPONENTS,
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
	/** Extension IDs that lost an automatic pick, in the order they sort; none once the owner chose. */
	overridden: readonly string[]
}>

/** The running extensions that replace `name`, by ID in code unit order, which every machine shares. */
function offersFor<K extends ReplaceableComponent>(
	name: K,
	running: readonly string[],
): Array<readonly [extId: string, component: ReplacementComponent<K>]> {
	const offered: Array<readonly [string, ReplacementComponent<K>]> = []
	for (const extId of new Set(running)) {
		const component = webPluginSpec(extId)?.replace?.[name]
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `replace` types each entry by its own name
		if (typeof component === 'function') offered.push([extId, component])
	}
	return offered.toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
}

/** Every component some running extension replaces, with the extensions that do. */
export function replacementOffers(
	running: readonly string[],
): ReadonlyArray<Readonly<{ name: ReplaceableComponent; extIds: readonly string[] }>> {
	return REPLACEABLE_COMPONENTS.map((name) => ({
		name,
		extIds: offersFor(name, running).map(([extId]) => extId),
	})).filter(({ extIds }) => extIds.length > 0)
}

/**
 * The replacement of component `name` among the running extensions (`/meta` `extensions`).
 *
 * The site owner's choice (`/meta` `replacements`) decides. Without one, or while the chosen
 * extension offers nothing, the extension ID that sorts first wins and the others are named in
 * `overridden`.
 */
export function pickReplacement<K extends ReplaceableComponent>(
	name: K,
	running: readonly string[] | undefined,
	choices?: MetaDto['replacements'],
): PickedReplacement<K> | undefined {
	const choice = choices?.[name]
	if (running === undefined || choice === null) return undefined
	const offered = offersFor(name, running)
	const chosen = offered.find(([extId]) => extId === choice)
	if (chosen) return { extId: chosen[0], component: chosen[1], overridden: [] }
	const [first, ...rest] = offered
	if (first === undefined) return undefined
	return { extId: first[0], component: first[1], overridden: rest.map(([extId]) => extId) }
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
			'Choose one on the plugins page of the admin area.',
	)
}

/** Test hook: forgets which conflicts were already named. */
export function resetReplaceableWarnings(): void {
	warned.clear()
}

/**
 * Wraps the built-in implementation of `name`. The result renders the replacement that
 * `pickReplacement` settles on, inside that extension's error boundary, handing it `Default`;
 * with none, or when the replacement throws, it renders `Default` itself.
 */
export function Replaceable<K extends ReplaceableComponent>(
	name: K,
	Default: ComponentType<ReplaceableComponentProps[K]>,
): (props: ReplaceableComponentProps[K]) => ReactNode {
	function ReplaceableComponent(props: ReplaceableComponentProps[K]) {
		const meta: Pick<MetaDto, 'extensions' | 'replacements'> | null | undefined =
			useRouteLoaderData<typeof rootLoader>('root')?.meta
		const picked = pickReplacement(name, meta?.extensions, meta?.replacements)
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
