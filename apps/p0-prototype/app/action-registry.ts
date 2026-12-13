import type { Context, Hono } from 'hono'

/** The prototype's stand-in for the `api` plugin's ext ingress: parameterless plugin actions. */
export interface ActionRegistry {
	registerAction(
		pluginId: string,
		action: string,
		spec: { readonly method?: 'GET' | 'POST' },
		handler: () => unknown,
	): () => void
}

export function createActionRegistry(): ActionRegistry & { mount(app: Hono): void } {
	const actions = new Map<string, () => unknown>()
	return {
		registerAction(pluginId, action, spec, handler) {
			const key = `${spec.method ?? 'GET'} ${pluginId}/${action}`
			actions.set(key, handler)
			return () => {
				if (actions.get(key) === handler) actions.delete(key)
			}
		},
		mount(app) {
			app.all('/api/forum/ext/:pluginId/:action', (c: Context) => {
				const { pluginId, action } = c.req.param()
				const handler = actions.get(`${c.req.method} ${pluginId}/${action}`)
				return handler ? c.json(handler()) : c.notFound()
			})
		},
	}
}
