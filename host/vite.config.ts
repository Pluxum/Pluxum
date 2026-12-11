import packConfig from './tsdown.config'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig, lazyPlugins } from 'vite-plus'
import { vitePreset } from '@pluxel/services/vite'
import { resolveHostEnv } from '@pluxel/host/environment'

const webRoot = fileURLToPath(new URL('./web', import.meta.url))
const webEntry = fileURLToPath(new URL('./web/index.html', import.meta.url))
const entry = fileURLToPath(new URL('./src/app.ts', import.meta.url))

import { buildTask, checkCache } from '../scripts/vite-tasks'

export default defineConfig(() => {
	// Environment resolution takes explicit input; the dev server reads the process environment.
	const environment = resolveHostEnv({ ...process.env })
	return {
		pack: packConfig,
		run: {
			tasks: {
				'check-types': { command: 'tsc --noEmit --pretty false', cache: checkCache },
				'compile-web': {
					...buildTask('vp build --config vite.config.ts'),
					cache: { ...checkCache, output: ['web/dist/**'] },
				},
				'compile-server': {
					command: 'vp pack',
					dependsOn: ['compile-web'],
					cache: { ...checkCache, output: ['dist/**', '!dist/pluxel-distribution.json'] },
				},
				compile: {
					command: 'pluxel distribution create ./dist',
					dependsOn: ['compile-server'],
					cache: { ...checkCache, output: ['dist/pluxel-distribution.json'] },
				},
			},
		},

		root: webRoot,
		appType: 'spa',
		resolve: {
			// tsconfig `paths` only redirect type-checking to built declarations (see tsconfig.json);
			// runtime resolution must keep using package exports.
			tsconfigPaths: false,
		},
		environments: {
			client: {
				resolve: {
					// valibot-form links to the Pluxel checkout, whose own React and Mantine copies
					// would split the admin page's hooks and theme context.
					dedupe: ['react', 'react-dom', '@mantine/core', '@mantine/hooks'],
				},
			},
		},
		server: {
			host: environment.hostBind ?? '127.0.0.1',
			port: environment.hostPort,
			strictPort: environment.hostPort !== undefined,
			// A configured public origin (e.g. Tailscale serve) must pass Vite's Host check.
			allowedHosts: environment.publicOrigin
				? [new URL(environment.publicOrigin).hostname]
				: undefined,
		},
		build: {
			outDir: 'dist',
			emptyOutDir: true,
			manifest: true,
		},
		optimizeDeps: {
			entries: [webEntry],
		},
		plugins: lazyPlugins(() => [react(), vitePreset({ entry, scripts: true })]),
	}
})
