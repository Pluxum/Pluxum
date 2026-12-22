// What a plugin in its own repository relies on: the types of the forum's services and a
// `tsdown.config.ts` that typechecks.
import { definePlugin } from '@pluxum/sdk'
import type { ApiService, ForumService, UiSlotContribution } from '@pluxum/sdk/forum'
import type { UserConfig } from 'tsdown'
import { describe, expect, expectTypeOf, it } from 'vitest'
import { z } from 'zod'

import { createPluginPackageConfig } from '../src/build'

// Type-only: tsc fails when the services lose their types or a contribution no longer fits.
export class GreeterPlugin extends definePlugin({
	id: 'greeter',
	inject: ['forum', 'api'],
}) {
	override setup(): void {
		expectTypeOf(this.forum).toEqualTypeOf<ForumService>()
		expectTypeOf(this.api).toEqualTypeOf<ApiService>()
		const slots: UiSlotContribution = { id: 'greeter', slots: ['home.sidebar'] }
		this.forum.registerUiSlots(slots)
		this.api.registerExtAction({
			extId: 'greeter',
			action: 'greet',
			method: 'POST',
			login: true,
			input: z.object({ name: z.string() }),
			output: z.object({ greeting: z.string() }),
			handle: async ({ principal, input }) => {
				expectTypeOf(input).toEqualTypeOf<{ name: string }>()
				expectTypeOf(this.forum.can(principal, 'thread.create')).toEqualTypeOf<boolean>()
				throw new Error('type-only')
			},
		})
	}
}

describe('a plugin package', () => {
	it('hands tsdown a config it accepts', () => {
		const config: UserConfig[] = createPluginPackageConfig({ web: 'src/web.tsx' })
		expect(config).toHaveLength(2)
	})
})
