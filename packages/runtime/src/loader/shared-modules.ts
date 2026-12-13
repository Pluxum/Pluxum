import { createRequire, registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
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
 * Resolves shared modules from an arbitrary host package URL (e.g. `import.meta.url` inside an app)
 * so both backend (`@pluxum/sdk`) and frontend/SSR (`react`, `@pluxum/ui`) singletons resolve identically.
 */
export function resolveSharedModulesFrom(
	baseUrl: string,
	specifiers: readonly string[],
): Readonly<Record<string, string>> {
	const req = createRequire(baseUrl)
	const resolved: Record<string, string> = {}
	for (const specifier of specifiers) {
		resolved[specifier] = pathToFileURL(req.resolve(specifier)).href
	}
	return Object.freeze(resolved)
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
