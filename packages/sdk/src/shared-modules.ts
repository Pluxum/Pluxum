// No imports: this module is bundled into browser code through `@pluxum/sdk/web`.

/**
 * Frontend modules shared via `<script type="importmap">` so SSR and browser
 * plugin bundles never load duplicate React or UI contexts.
 */
export const FRONTEND_SHARED_MODULES: readonly [
	'react',
	'react/jsx-runtime',
	'react/jsx-dev-runtime',
	'react-dom',
	'react-router',
	'@pluxum/sdk/web',
	'@pluxum/ui',
	'@lingui/core',
	'@lingui/react',
	'@tanstack/react-query',
	'lucide-react',
	'@tiptap/core',
] = [
	'react',
	'react/jsx-runtime',
	'react/jsx-dev-runtime',
	'react-dom',
	'react-router',
	'@pluxum/sdk/web',
	'@pluxum/ui',
	'@lingui/core',
	'@lingui/react',
	'@tanstack/react-query',
	'lucide-react',
	'@tiptap/core',
]
