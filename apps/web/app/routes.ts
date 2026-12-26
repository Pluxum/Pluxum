import {
	type RouteConfig,
	type RouteConfigEntry,
	index,
	layout,
	route,
} from '@react-router/dev/routes'

/** Most path segments of a plugin page; see `PLUGIN_PAGE_DEPTH` in app/lib/plugin-pages.ts. */
const PLUGIN_PAGE_DEPTH = 4

// Pages of plugins (`WebPluginSpec.pages`), served by routes/plugin-page.tsx. A router cannot hang
// the thread detail under a splat, so there is one list route per path depth (`:p1`, `:p1/:p2`, …)
// with the detail below it, exactly like a core list. Dynamic segments rank under every core route
// (which all start with a fixed word), so a core page always wins and a URL no plugin page claims
// falls to a 404 from the loader.
function pluginPageRoutes(): RouteConfigEntry[] {
	return Array.from({ length: PLUGIN_PAGE_DEPTH }, (_, at) => {
		const depth = at + 1
		const path = Array.from({ length: depth }, (_segment, segment) => `:p${segment + 1}`).join('/')
		return route(path, 'routes/plugin-page.tsx', { id: `routes/plugin-page-${depth}` }, [
			route('t/:id', 'routes/thread.tsx', { id: `routes/plugin-page-${depth}-thread` }),
		])
	})
}

// Every page sits inside the stage layout, which owns the category column, so the frame is the
// same from the overview to a thread. Every list route (`handle.stage.layer === 'list'`) opens
// threads beside it through a nested `t/:id` detail, so a thread reached from a category, a search
// or a profile keeps that list in view. See app/lib/stage.ts.
export default [
	layout('routes/forum-stage.tsx', [
		index('routes/home.tsx'),
		// The overview's feed beside a thread opened from it.
		route('home', 'routes/home-list.tsx', [
			route('t/:id', 'routes/thread.tsx', { id: 'routes/home-thread' }),
		]),
		route('c/:slug', 'routes/category.tsx', [
			route('new', 'routes/thread-new.tsx'),
			route('t/:id', 'routes/thread.tsx'),
		]),
		route('search', 'routes/search.tsx', [
			route('t/:id', 'routes/thread.tsx', { id: 'routes/search-thread' }),
		]),
		route('u/:userId', 'routes/user.tsx', [
			route('t/:id', 'routes/thread.tsx', { id: 'routes/user-thread' }),
		]),
		// The admin area; its layout turns away anyone without `admin.access`.
		route('admin', 'routes/admin.tsx', [
			index('routes/admin-index.ts'),
			route('overview', 'routes/admin-overview.tsx'),
			route('site', 'routes/admin-site.tsx'),
			route('boards', 'routes/admin-boards.tsx'),
			route('boards/:categoryId', 'routes/admin-category.tsx'),
			route('users', 'routes/admin-users.tsx'),
			route('users/:userId', 'routes/admin-user.tsx'),
			route('roles', 'routes/admin-roles.tsx'),
			route('roles/:roleId', 'routes/admin-role.tsx'),
			route('check', 'routes/admin-check.tsx'),
			route('plugins', 'routes/admin-plugins.tsx'),
			route('plugins/install', 'routes/admin-plugin-install.tsx'),
			route('plugins/:pluginId', 'routes/admin-plugin.tsx'),
			route('market', 'routes/admin-market.tsx'),
			route('market/p/:id', 'routes/admin-market-plugin.tsx'),
			route('ops', 'routes/admin-ops.tsx'),
			route('audit', 'routes/admin-audit.tsx'),
		]),
		route('settings/:section?', 'routes/settings.tsx'),
		route('market', 'routes/market.tsx', [route('p/:id', 'routes/market-plugin.tsx')]),
		route('login', 'routes/login.tsx'),
		route('reset-password', 'routes/reset-password.tsx'),
		route('verify-email', 'routes/verify-email.tsx'),
		route('unsubscribe', 'routes/unsubscribe.tsx'),
		...pluginPageRoutes(),
	]),
	route('t/:id/:floor?', 'routes/thread-shortlink.ts'),
	route('manifest.webmanifest', 'routes/manifest.ts'),
	// Atom feeds of the site, a category and a person.
	route('feed.xml', 'routes/feed.ts', { id: 'routes/feed-site' }),
	route('c/:slug/feed.xml', 'routes/feed.ts', { id: 'routes/feed-category' }),
	route('u/:userId/feed.xml', 'routes/feed.ts', { id: 'routes/feed-user' }),
	// Write actions of extension plugins, called by their slot components.
	route('ext/:extId/:action', 'routes/ext-action.ts'),
	// Any other URL: matching a route lets the root loader run, so the 404 page is in the visitor's
	// language and keeps the shell's data like every other page.
	route('*', 'routes/not-found.tsx'),
] satisfies RouteConfig
