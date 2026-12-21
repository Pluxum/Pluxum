// The server half of installed plugins' frontends: what a page's <head> loads and their catalogs.
import type { Messages } from '@lingui/core'
import type { PluxumRuntime } from '@pluxum/runtime'

import type { LocaleId } from './locale'

export interface InstalledPluginAssets {
	readonly scripts: ReadonlyArray<{ readonly id: string; readonly href: string }>
	readonly styles: readonly string[]
}

/** What a page loads for the running installed plugins; null when none has a frontend. */
export function installedPluginAssets(runtime: PluxumRuntime): InstalledPluginAssets | null {
	const frontends = runtime.listWebFrontends()
	if (frontends.length === 0) return null
	return {
		scripts: frontends.map(({ id, bundle }) => ({
			id,
			href: import.meta.env.DEV
				? `/@fs${bundle.dir}/client.mjs`
				: `/plugin-assets/${bundle.mountId}/client.mjs`,
		})),
		styles: frontends
			.filter(({ bundle }) => bundle.hasStyle)
			.map(({ bundle }) => `/plugin-assets/${bundle.mountId}/style.css`),
	}
}

const MESSAGES = Symbol.for('pluxum.installedPluginMessages')

/** Binds the runtime whose installed plugins bring catalogs; global like the in-process API. */
export function setInstalledPluginMessages(runtime: PluxumRuntime): void {
	Reflect.set(globalThis, MESSAGES, (locale: string): Messages =>
		Object.assign(
			{},
			...runtime
				.listWebFrontends()
				.toReversed()
				.map(({ bundle }) =>
					Object.hasOwn(bundle.messages, locale) ? bundle.messages[locale] : undefined,
				),
		),
	)
}

/** The running installed plugins' messages in one language. */
export function installedPluginMessages(locale: LocaleId): Messages {
	const source: unknown = Reflect.get(globalThis, MESSAGES)
	if (typeof source !== 'function') return {}
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- bound by setInstalledPluginMessages
	return (source as (locale: string) => Messages)(locale)
}
