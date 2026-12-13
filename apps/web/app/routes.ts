import { type RouteConfig, index, layout, route } from '@react-router/dev/routes'

// Every page sits inside the stage layout, which owns the category column, so the frame is the
// same from the overview to a thread. Every list route (`handle.stage.layer === 'list'`) opens
// threads beside it through a nested `t/:id` detail, so a thread reached from a category, a search
// or a profile keeps that list in view. See app/lib/stage.ts.
export default [
	layout('routes/forum-stage.tsx', [
		index('routes/home.tsx'),
		route('c/:slug', 'routes/category.tsx', [
			route('new', 'routes/thread-new.tsx'),
			route('t/:id', 'routes/thread.tsx'),
		]),
		route('search', 'routes/search.tsx', [
			route('t/:id', 'routes/thread.tsx', { id: 'routes/search-thread' }),
		]),
		// A topic (Pluxum Tags); 404 while the plugin is stopped.
		route('tags/:name', 'routes/tag.tsx', [
			route('t/:id', 'routes/thread.tsx', { id: 'routes/tag-thread' }),
		]),
		// A collection (Pluxum Collections); 404 while the plugin is stopped.
		route('collections/:collectionId', 'routes/collection.tsx', [
			route('t/:id', 'routes/thread.tsx', { id: 'routes/collection-thread' }),
		]),
		route('u/:userId', 'routes/user.tsx', [
			route('t/:id', 'routes/thread.tsx', { id: 'routes/user-thread' }),
		]),
		route('messages', 'routes/messages.tsx', [route(':id', 'routes/conversation.tsx')]),
		route('notifications', 'routes/notifications.tsx'),
		route('moderation', 'routes/moderation.tsx'),
		// The admin area; its layout turns away anyone without `admin.access`.
		route('admin', 'routes/admin.tsx', [
			index('routes/admin-index.ts'),
			route('site', 'routes/admin-site.tsx'),
			route('site/categories/:categoryId', 'routes/admin-category.tsx'),
			route('users', 'routes/admin-users.tsx'),
			route('users/:userId', 'routes/admin-user.tsx'),
			route('roles', 'routes/admin-roles.tsx'),
			route('roles/:roleId', 'routes/admin-role.tsx'),
			route('check', 'routes/admin-check.tsx'),
		]),
		route('login', 'routes/login.tsx'),
		route('reset-password', 'routes/reset-password.tsx'),
		route('verify-email', 'routes/verify-email.tsx'),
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
