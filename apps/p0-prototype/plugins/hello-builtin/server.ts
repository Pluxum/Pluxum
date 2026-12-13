import { definePlugin } from '@pluxum/sdk'

export const BUILTIN_GREETING = 'Hello from built-in plugin v1'

export default class HelloBuiltinPlugin extends definePlugin({
	id: 'hello-builtin',
	inject: ['httpRegistry'],
}) {
	setup(): void {
		const dispose = this.httpRegistry.registerAction(
			'hello-builtin',
			'greet',
			{ method: 'GET' },
			() => ({
				plugin: 'hello-builtin',
				greeting: BUILTIN_GREETING,
			}),
		)
		this.ctx.onDispose(dispose)
	}
}
