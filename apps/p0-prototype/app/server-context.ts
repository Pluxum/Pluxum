import type { PluxumRuntime } from '@pluxum/runtime'
import type { InProcessFetch } from '@pluxum/runtime/http'
import type { ImportMapData } from '@pluxum/runtime/web'
import { createContext } from 'react-router'
import type { ActionRegistry } from './action-registry'
import type { ExternalWebAssetDescriptor } from './lib/web-plugins'

declare module '@pluxum/sdk' {
	interface Services {
		httpRegistry: ActionRegistry
	}
}

export interface PluxumServerContext {
	readonly apiFetch: InProcessFetch
	readonly runtime: PluxumRuntime
	readonly epoch: number
	readonly importMap: ImportMapData
	readonly externalWebAssets: readonly ExternalWebAssetDescriptor[]
	readonly incrementActionCount: () => number
	readonly getActionCount: () => number
}

export const pluxumServerContext: ReturnType<typeof createContext<PluxumServerContext>> =
	createContext<PluxumServerContext>()
