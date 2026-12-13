import { CORE_MIGRATIONS_DIR, ForumCorePlugin, type ForumApi } from '@pluxum/core'
import type { TestRuntimeHarness } from '@pluxum/runtime/testing'

/**
 * Registers core and hands out the running instance, whose introspection methods are not part of
 * the `forum` service.
 */
export function registerCore(harness: TestRuntimeHarness): () => ForumCorePlugin {
	let running: ForumCorePlugin | undefined
	const capture = (core: ForumCorePlugin) => {
		running = core
	}
	class CapturedCore extends ForumCorePlugin {
		override async setup(): Promise<ForumApi> {
			capture(this)
			return super.setup()
		}
	}
	harness.register(CapturedCore, { migrations: CORE_MIGRATIONS_DIR })
	return () => {
		if (!running || harness.runtime.getState('core')?.status !== 'running') {
			throw new Error('ForumCorePlugin is not running')
		}
		return running
	}
}
