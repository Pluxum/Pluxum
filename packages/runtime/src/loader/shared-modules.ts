import { registerHooks } from 'node:module'
import { BACKEND_SHARED_MODULES } from '@pluxum/sdk'

export interface SharedModuleHookHandle {
	readonly resolved: Readonly<Record<string, string>>
	unregister(): void
}

export interface RegisterSharedModuleHooksOptions {
	readonly resolutions?: Readonly<Record<string, string>>
}

/**
 * Resolves shared modules using a caller-supplied ESM resolver callback (typically
 * `(specifier) => import.meta.resolve(specifier)` inside a host ESM entry module).
 */
export function resolveSharedModulesWith(
	resolver: (specifier: string) => string,
	specifiers: readonly string[],
): Readonly<Record<string, string>> {
	const resolved: Record<string, string> = {}
	for (const specifier of specifiers) {
		resolved[specifier] = resolver(specifier)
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
	const frozenResolved: Readonly<Record<string, string>> = Object.freeze({
		...resolveSharedModulesWith(
			(specifier) => import.meta.resolve(specifier),
			BACKEND_SHARED_MODULES,
		),
		...options.resolutions,
	})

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
