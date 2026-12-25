// The server half of installed plugins' frontends: what a page's <head> loads and their catalogs.
import type { Messages } from '@lingui/core'
import type { PluxumRuntime } from '@pluxum/runtime'

import { localeFallbackChain } from '@pluxum/domain'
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

/**
 * Lingui v6 expects compiled message arrays (e.g. `["Guestbook"]` or `["Hello ", ["name"]]`).
 * Third-party plugins often ship plain JSON strings in `dist/locales/*.json`; convert simple
 * strings (literal text and `{name}` placeholders) so Lingui never logs "Uncompiled message detected".
 */
function compilePlainMessage(message: string): Messages[string] {
	if (message.includes("'") || /\{[^}]*,/.test(message)) return message
	const parts: Array<string | [string]> = []
	let last = 0
	const placeholderRe = /\{([A-Za-z0-9_]+)\}/g
	for (const match of message.matchAll(placeholderRe)) {
		const index = match.index ?? 0
		if (index > last) parts.push(message.slice(last, index))
		const name = match[1]
		if (name !== undefined) parts.push([name])
		last = index + match[0].length
	}
	if (last < message.length || parts.length === 0) parts.push(message.slice(last))
	return parts
}

function normalizeMessages(raw: Record<string, string | readonly unknown[]> | undefined): Messages {
	if (raw === undefined) return {}
	const out: Messages = {}
	for (const [id, value] of Object.entries(raw)) {
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- validated by readPluginWebBundle
		out[id] = typeof value === 'string' ? compilePlainMessage(value) : (value as Messages[string])
	}
	return out
}

/** Binds the runtime whose installed plugins bring catalogs; global like the in-process API. */
export function setInstalledPluginMessages(runtime: Pick<PluxumRuntime, 'listWebFrontends'>): void {
	Reflect.set(globalThis, MESSAGES, (locale: string): Messages => {
		const fallbacks = localeFallbackChain(locale).toReversed()
		const merged: Messages = {}
		for (const { bundle } of runtime.listWebFrontends().toReversed()) {
			for (const candidate of fallbacks) {
				if (Object.hasOwn(bundle.messages, candidate)) {
					Object.assign(merged, normalizeMessages(bundle.messages[candidate]))
				}
			}
		}
		return merged
	})
}

/** The running installed plugins' messages in one language. */
export function installedPluginMessages(locale: LocaleId): Messages {
	const source: unknown = Reflect.get(globalThis, MESSAGES)
	if (typeof source !== 'function') return {}
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- bound by setInstalledPluginMessages
	return (source as (locale: string) => Messages)(locale)
}
