import { index, layout, route, type RouteConfig } from '@react-router/dev/routes'

export default [
	layout('routes/forum-stage.tsx', [
		index('routes/home.tsx'),
		route('*', 'routes/plugin-dispatch.tsx'),
	]),
] satisfies RouteConfig
