import type { RegisteredWebPluginEntry, WebPluginSpec } from '@pluxum/sdk/web'
import React, { startTransition, StrictMode } from 'react'
import { hydrateRoot } from 'react-dom/client'
import { HydratedRouter } from 'react-router/dom'
import { helloBuiltinWebPlugin } from '../plugins/hello-builtin/web'
import { getWindowExternalWebAssets, setRegisteredWebPlugins } from './lib/web-plugins'

Reflect.set(globalThis, 'pluxumHostReact', React)

function isWebPluginSpec(value: unknown): value is WebPluginSpec {
	return typeof value === 'object' && value !== null
}

async function hydrateApp(): Promise<void> {
	const plugins: RegisteredWebPluginEntry[] = [{ id: 'hello-builtin', spec: helloBuiltinWebPlugin }]
	const assets = getWindowExternalWebAssets()
	const loaded = await Promise.all(
		assets.map(async (asset) => {
			const mod: unknown = await import(/* @vite-ignore */ asset.clientUrl)
			const spec =
				typeof mod === 'object' && mod !== null && 'default' in mod
					? Reflect.get(mod, 'default')
					: undefined
			if (!isWebPluginSpec(spec)) {
				throw new TypeError(`External web plugin "${asset.id}" must default-export a WebPluginSpec`)
			}
			return { id: asset.id, spec } satisfies RegisteredWebPluginEntry
		}),
	)
	plugins.push(...loaded)
	setRegisteredWebPlugins(plugins)

	startTransition(() => {
		hydrateRoot(
			document,
			<StrictMode>
				<HydratedRouter />
			</StrictMode>,
		)
	})
}

void hydrateApp()
