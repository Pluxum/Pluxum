// Types the forum's services for a plugin: `import type {} from '@pluxum/sdk/forum'` once, and
// `inject: ['forum', 'api']` gives `this.forum` and `this.api` their types. It is a separate entry
// because `@pluxum/core` and the built-in plugins declare the same names with their full types.
import type { ApiService, ForumService } from './services.ts'

declare module '@pluxum/sdk' {
	interface Services {
		forum: ForumService
		api: ApiService
	}
}

export type * from './services.ts'
