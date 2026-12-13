// Single-process Pluxum frontend + Hono backend powered by React Router 8 + PluxumRuntime.
import { lingui } from '@lingui/vite-plugin'
import { reactRouter } from '@react-router/dev/vite'
import babel from '@rolldown/plugin-babel'
import tailwindcss from '@tailwindcss/vite'
import { reactRouterHonoServer } from 'react-router-hono-server/dev'
import { defineConfig } from 'vite-plus'

const devOrigin = process.env.FORUM_WEB_DEV_ORIGIN ?? process.env.FORUM_WEB_PUBLIC_ORIGIN

const WEB_SSR_EXTERNALS = [
	'@electric-sql/pglite',
	'@heroui/react',
	'@hono/node-server',
	'@hono/standard-validator',
	'@node-rs/jieba',
	'@pluxum/api',
	'@pluxum/auth',
	'@pluxum/core',
	'@pluxum/domain',
	'@pluxum/posts',
	'@pluxum/footer',
	'@pluxum/attachments',
	'@pluxum/presence',
	'@pluxum/search',
	'@pluxum/og',
	'@pluxum/activitypub',
	'@pluxum/runtime',
	'@pluxum/runtime/http',
	'@pluxum/runtime/vite',
	'@pluxum/runtime/web',
	'@pluxum/sdk',
	'@pluxum/sdk/web',
	'@pluxum/ui',
	'@takumi-rs/core',
	'better-result',
	'croner',
	'drizzle-orm',
	'drizzle-orm/pg-core',
	'hono',
	'jose',
	'keyv',
	'lru-cache',
	'marked',
	'pg',
	'pg-boss',
	'react',
	'react-dom',
	'react-dom/client',
	'react-dom/server',
	'react-router',
	'react-router-hono-server',
	'react/jsx-runtime',
	'redis',
	'sanitize-html',
	'tinypool',
	'zod',
]

/**
 * Built-in plugins: Vite transforms their TypeScript source in dev (Node's type stripping can't load
 * parameter properties and the like), while the production server loads their packed `dist`.
 */
const BUILT_IN_PLUGINS = new Set([
	'@pluxum/api',
	'@pluxum/auth',
	'@pluxum/core',
	'@pluxum/posts',
	'@pluxum/attachments',
	'@pluxum/footer',
	'@pluxum/presence',
	'@pluxum/search',
	'@pluxum/og',
	'@pluxum/activitypub',
])

export default defineConfig({
	// Lingui's `t`/`<Trans>` macros are compiled by its Babel plugin (run through rolldown); the
	// `lingui()` plugin makes `import('./x.po')` return the compiled catalog.
	plugins: [
		tailwindcss(),
		reactRouter(),
		lingui(),
		babel({ plugins: ['@lingui/babel-plugin-lingui-macro'] }),
		reactRouterHonoServer({
			serverEntryPoint: 'app/server.ts',
			dev: {
				exclude: [/^\/__pluxum_shared\//],
			},
		}),
	],
	ssr: {
		external: WEB_SSR_EXTERNALS.filter((id) => !BUILT_IN_PLUGINS.has(id)),
	},
	environments: {
		client: {
			build: {
				target: ['es2020', 'chrome87', 'edge88', 'firefox78', 'safari14'],
			},
		},
		ssr: {
			build: {
				target: 'es2022',
				rollupOptions: {
					external: WEB_SSR_EXTERNALS,
				},
			},
		},
	},
	server: {
		host: '127.0.0.1',
		port: Number(process.env.PORT ?? 3000),
		strictPort: true,
		allowedHosts: devOrigin ? [new URL(devOrigin).hostname] : undefined,
	},
})
