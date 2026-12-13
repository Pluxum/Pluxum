import { resolve } from 'node:path'
import { PluxumRuntime } from '@pluxum/runtime'
import { getOrCreateDevSingleton, pluxumRuntimeVite } from '@pluxum/runtime/vite'
import { pluxumSharedModulesVite } from '@pluxum/runtime/web'
import { reactRouter } from '@react-router/dev/vite'
import tailwindcss from '@tailwindcss/vite'
import { reactRouterHonoServer } from 'react-router-hono-server/dev'
import { defineConfig } from 'vite-plus'

export const P0_SHARED_CLIENT_MODULES: readonly [
	'react',
	'react/jsx-runtime',
	'react-dom',
	'react-router',
	'@heroui/react',
	'@pluxum/sdk/web',
	'@pluxum/ui',
] = [
	'react',
	'react/jsx-runtime',
	'react-dom',
	'react-router',
	'@heroui/react',
	'@pluxum/sdk/web',
	'@pluxum/ui',
]

const P0_SSR_EXTERNALS = [
	'react',
	'react/jsx-runtime',
	'react-dom',
	'react-dom/client',
	'react-dom/server',
	'react-router',
	'@heroui/react',
	'@pluxum/sdk',
	'@pluxum/sdk/web',
	'@pluxum/ui',
	'@pluxum/runtime',
	'@pluxum/runtime/http',
	'@pluxum/runtime/vite',
	'@pluxum/runtime/web',
	'better-result',
	'drizzle-orm',
	'drizzle-orm/pg-core',
	'hono',
	'@hono/node-server',
	'@hono/standard-validator',
	'zod',
	'pg',
]

export default defineConfig({
	plugins: [
		pluxumSharedModulesVite({
			modules: P0_SHARED_CLIENT_MODULES,
		}),
		pluxumRuntimeVite({
			runtime: () => getOrCreateDevSingleton('p0-prototype:runtime', () => new PluxumRuntime()),
			plugins: [
				{
					id: 'hello-builtin',
					rootDir: resolve(import.meta.dirname, 'plugins/hello-builtin'),
					entryFile: resolve(import.meta.dirname, 'plugins/hello-builtin/server.ts'),
				},
			],
		}),
		tailwindcss(),
		reactRouter(),
		reactRouterHonoServer({
			serverEntryPoint: 'app/server.ts',
			dev: {
				exclude: [/^\/__pluxum_shared\//],
			},
		}),
	],
	ssr: {
		external: P0_SSR_EXTERNALS,
	},
	environments: {
		ssr: {
			build: {
				rollupOptions: {
					external: P0_SSR_EXTERNALS,
				},
			},
		},
	},
	build: {
		target: ['es2022', 'chrome89', 'edge89', 'firefox108', 'safari16.4'],
	},
	server: {
		host: '127.0.0.1',
		port: Number(process.env.PORT ?? 4173),
		strictPort: true,
	},
})
