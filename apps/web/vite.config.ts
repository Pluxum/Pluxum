// Single-process Pluxum frontend + Hono backend powered by React Router 8 + PluxumRuntime.
import { lingui } from '@lingui/vite-plugin'
import { reactRouter } from '@react-router/dev/vite'
import babel from '@rolldown/plugin-babel'
import tailwindcss from '@tailwindcss/vite'
import { pluxumWebPluginsVite } from '@pluxum/runtime/web'
import { reactRouterHonoServer } from 'react-router-hono-server/dev'
import { defineConfig } from 'vite-plus'

const devOrigin = process.env.FORUM_WEB_DEV_ORIGIN ?? process.env.FORUM_WEB_PUBLIC_ORIGIN

const WEB_SSR_EXTERNALS = [
	'@electric-sql/pglite',
	'@heroui/react',
	'@hono/node-server',
	'@hono/standard-validator',
	'@pluxum/agents',
	'@node-rs/jieba',
	'@pluxum/api',
	'@pluxum/auth',
	'@pluxum/bounty',
	'@pluxum/core',
	'@pluxum/digest',
	'@pluxum/domain',
	'@pluxum/follows',
	'@pluxum/forks',
	'@pluxum/posts',
	'@pluxum/moderation',
	'@pluxum/messages',
	'@pluxum/collections',
	'@pluxum/annotations',
	'@pluxum/quotes',
	'@pluxum/mail',
	'@pluxum/modes',
	'@pluxum/notifications',
	'@pluxum/push',
	'@pluxum/weather',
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
	'@pluxum/tags',
	'@pluxum/trust',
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
const SHARED_PACKAGES = /^@pluxum\/(?:domain|runtime|sdk|ui)(?:\/|$)/
const BUILT_IN_PLUGINS = new Set(
	WEB_SSR_EXTERNALS.filter((id) => id.startsWith('@pluxum/') && !SHARED_PACKAGES.test(id)),
)

export default defineConfig({
	run: {
		tasks: {
			compile: {
				command: 'react-router build',
				dependsOn: [
					{ task: 'compile', from: ['dependencies', 'devDependencies', 'peerDependencies'] },
				],
				cache: false,
			},
			// The type check and the tests load the packages' `dist` (this config imports
			// `@pluxum/runtime/web` from it), so they wait for the builds instead of racing them.
			'check-types': {
				command: 'react-router typegen && tsc --noEmit --pretty false',
				dependsOn: [
					{ task: 'compile', from: ['dependencies', 'devDependencies', 'peerDependencies'] },
				],
				cache: false,
			},
			'check-tests': {
				command: 'vitest run',
				dependsOn: [
					{ task: 'compile', from: ['dependencies', 'devDependencies', 'peerDependencies'] },
				],
				cache: false,
			},
		},
	},
	// Lingui's `t`/`<Trans>` macros are compiled by its Babel plugin (run through rolldown); the
	// `lingui()` plugin makes `import('./x.po')` return the compiled catalog.
	plugins: [
		tailwindcss(),
		reactRouter(),
		pluxumWebPluginsVite({ packages: [...BUILT_IN_PLUGINS] }),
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
		// `@pluxum/ui` carries Lingui macros, which only Vite's babel pass compiles, so dev transforms
		// its source like a built-in plugin's; production loads its packed `dist`.
		external: WEB_SSR_EXTERNALS.filter((id) => !BUILT_IN_PLUGINS.has(id) && id !== '@pluxum/ui'),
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
