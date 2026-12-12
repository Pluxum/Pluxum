import { registerHooks } from 'node:module'
import { BACKEND_SHARED_MODULES } from '@pluxum/sdk'

export interface SharedModuleHookHandle {
	readonly resolved: Readonly<Record<string, string>>
	unregister(): void
}

export interface RegisterSharedModuleHooksOptions {
	readonly resolutions?: Readonly<Record<string, string>>
	readonly extraSpecifiers?: readonly string[]
}

/**
 * Resolves the host's canonical URLs for every shared backend module using the
 * host runtime's own module resolution context.
 */
export function resolveHostSharedModules(
	extraSpecifiers: readonly string[] = [],
): Readonly<Record<string, string>> {
	const resolved: Record<string, string> = {}
	for (const specifier of [...BACKEND_SHARED_MODULES, ...extraSpecifiers]) {
		resolved[specifier] = import.meta.resolve(specifier)
	}
	return Object.freeze(resolved)
}

/**
 * Registers a synchronous Node 24 `module.registerHooks()` resolver on the main thread
 * so dynamically imported external plugins receive the exact same in-memory module instances
 * as the host process.
 */
export function registerSharedModuleHooks(
	options: RegisterSharedModuleHooksOptions = {},
): SharedModuleHookHandle {
	const resolved: Record<string, string> = {
		...resolveHostSharedModules(options.extraSpecifiers),
		...options.resolutions,
	}
	const frozenResolved = Object.freeze(resolved)

	const hooks = registerHooks({
		resolve(specifier, context, nextResolve) {
			if (Object.hasOwn(frozenResolved, specifier)) {
				const url = frozenResolved[specifier]
				if (url !== undefined) {
					return { url, shortCircuit: true }
				}
			}
			return nextResolve(specifier, context)
		},
	})

	let active = true
	return {
		resolved: frozenResolved,
		unregister() {
			if (!active) return
			active = false
			hooks.deregister()
		},
	}
}
