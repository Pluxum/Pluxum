import { serializeImportMap } from '@pluxum/runtime/web'
import { WebPluginProvider } from '@pluxum/sdk/web'
import { PluxumUiProvider } from '@pluxum/ui'
import { useEffect, type ReactNode } from 'react'
import { Links, Meta, Outlet, Scripts, useRouteLoaderData } from 'react-router'
import type { Route } from './+types/root'
import './app.css'
import { getRegisteredWebPlugins } from './lib/web-plugins'
import { pluxumServerContext } from './server-context'

export async function loader({ context }: Route.LoaderArgs) {
	const srv = context.get(pluxumServerContext)
	return {
		epoch: srv.runtime.getEpoch(),
		importMap: srv.importMap,
		externalWebAssets: srv.externalWebAssets,
		forum: { name: 'Pluxum P0' },
		pluginConfigs: {
			'hello-builtin': { badge: 'Built-in' },
			'hello-ext': { badge: 'External Tarball' },
		},
	}
}

export function Layout({ children }: { readonly children: ReactNode }): ReactNode {
	const rootData = useRouteLoaderData<typeof loader>('root')
	const importMap = rootData?.importMap ?? { imports: {} }
	const externalWebAssets = rootData?.externalWebAssets ?? []
	const serializedAssets = JSON.stringify(externalWebAssets).replaceAll('<', '\\u003c')
	const bootstrapScript = `globalThis[Symbol.for('pluxum.p0.externalWebAssets')] = ${serializedAssets};`

	return (
		<html lang="en">
			<head>
				<meta charSet="utf-8" />
				<meta name="viewport" content="width=device-width, initial-scale=1" />
				<title>Pluxum P0 Prototype</title>
				<script
					type="importmap"
					suppressHydrationWarning
					dangerouslySetInnerHTML={{ __html: serializeImportMap(importMap) }}
				/>
				<script suppressHydrationWarning dangerouslySetInnerHTML={{ __html: bootstrapScript }} />
				<Meta />
				<Links />
				{externalWebAssets.map((asset) =>
					asset.cssUrl ? <link key={asset.cssUrl} rel="stylesheet" href={asset.cssUrl} /> : null,
				)}
			</head>
			<body>
				{children}
				<Scripts />
			</body>
		</html>
	)
}

export default function App({ loaderData }: Route.ComponentProps): ReactNode {
	useEffect(() => {
		Reflect.set(globalThis, 'pluxumHydrated', true)
	}, [])

	return (
		<PluxumUiProvider theme="nord">
			<WebPluginProvider
				value={{
					epoch: loaderData.epoch,
					plugins: getRegisteredWebPlugins(),
					pluginConfigs: loaderData.pluginConfigs,
					forum: loaderData.forum,
				}}
			>
				<Outlet />
			</WebPluginProvider>
		</PluxumUiProvider>
	)
}
