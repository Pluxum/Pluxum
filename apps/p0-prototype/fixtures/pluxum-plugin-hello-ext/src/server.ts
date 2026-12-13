import { definePlugin } from '@pluxum/sdk'
import { Result } from 'better-result'
import { z } from 'zod'

interface HttpRegistryLike {
	registerAction(
		pluginId: string,
		action: string,
		spec: { readonly method?: 'GET' | 'POST' },
		handler: () => unknown,
	): () => void
}

function isHttpRegistryLike(value: unknown): value is HttpRegistryLike {
	return (
		typeof value === 'object' &&
		value !== null &&
		'registerAction' in value &&
		typeof value.registerAction === 'function'
	)
}

const GreetingConfig = z.object({
	label: z.string().default('External Tarball Plugin'),
})

export default class HelloExternalPlugin extends definePlugin({
	id: 'hello-ext',
	inject: ['httpRegistry'],
	config: GreetingConfig,
}) {
	setup(): void {
		const registry = Reflect.get(this, 'httpRegistry')
		if (!isHttpRegistryLike(registry)) {
			throw new TypeError('hello-ext requires httpRegistry service')
		}
		const label = this.ctx.config.label
		const greeting = Result.ok(`Hello from external tarball (${label})`)
		const dispose = registry.registerAction('hello-ext', 'greet', { method: 'GET' }, () => ({
			plugin: 'hello-ext',
			ok: greeting.isOk(),
			greeting: greeting.isOk() ? greeting.value : 'error',
		}))
		this.ctx.onDispose(dispose)
	}
}
