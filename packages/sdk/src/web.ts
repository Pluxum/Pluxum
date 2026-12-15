import {
	Component,
	createContext,
	createElement,
	Suspense,
	useContext,
	type ComponentType,
	type Context,
	type ErrorInfo,
	type ReactNode,
} from 'react'

export { FRONTEND_SHARED_MODULES } from './shared-modules.ts'

export const CORE_SLOTS: readonly [
	'post.footer',
	'post.actions',
	'post.before',
	'post.after',
	'thread.badges',
	'user.header',
	'thread.sidebar',
	'category.header',
	'thread.view',
	'composer.toolbar',
	'composer.editor',
	'user.profile.tabs',
	'shell.actions',
	'post.embeds',
	'home.sidebar',
	'home.banner',
	'category.badges',
	'thread.header',
] = [
	'post.footer',
	'post.actions',
	'post.before',
	'post.after',
	'thread.badges',
	'user.header',
	'thread.sidebar',
	'category.header',
	'thread.view',
	'composer.toolbar',
	'composer.editor',
	'user.profile.tabs',
	'shell.actions',
	'post.embeds',
	'home.sidebar',
	'home.banner',
	'category.badges',
	'thread.header',
]

export type CoreSlot = (typeof CORE_SLOTS)[number]

export const REPLACEABLE_COMPONENTS: readonly [
	'PostBody',
	'Avatar',
	'UserBadge',
	'PostHeader',
	'ThreadListItem',
	'Composer.Toolbar',
] = ['PostBody', 'Avatar', 'UserBadge', 'PostHeader', 'ThreadListItem', 'Composer.Toolbar']

export type ReplaceableComponent = (typeof REPLACEABLE_COMPONENTS)[number]

export interface WebPluginPageProps {
	readonly params: Readonly<Record<string, string | undefined>>
	readonly listPath: string | null
	readonly detailOpen: boolean
}

export interface WebPluginPageSpec {
	readonly path: string
	readonly list?: boolean
	readonly nav?: boolean
	readonly carry?: readonly string[]
	readonly component: unknown
}

export interface WebPluginCommandSpec {
	readonly id: string
	readonly label: string
	readonly run: () => void | Promise<void>
}

export interface WebPluginHotkeySpec {
	readonly key: string
	readonly label: string
	readonly run: () => void
}

export interface WebPluginAdminPageSpec {
	readonly path: string
	readonly title: string
	readonly component: unknown
}

export interface WebPluginSpec {
	readonly slots?: Readonly<Record<string, unknown>>
	readonly pages?: readonly WebPluginPageSpec[]
	readonly replace?: Partial<Readonly<Record<ReplaceableComponent, unknown>>>
	readonly commands?: readonly WebPluginCommandSpec[]
	readonly hotkeys?: readonly WebPluginHotkeySpec[]
	readonly admin?: Readonly<{ pages?: readonly WebPluginAdminPageSpec[] }>
}

/** Declares frontend slot contributions, pages, replaceable components, and admin views. */
export function defineWebPlugin<const TSpec extends WebPluginSpec>(spec: TSpec): Readonly<TSpec> {
	return Object.freeze(spec)
}

/**
 * What a plugin package's `./web` entry exports: one spec per extension ID (`UiSlotDto.extId`,
 * e.g. `forum-reactions`). A package that hosts several features (posts, modes) lists each one,
 * so the host mounts a feature's components only while `/meta` lists that extension.
 */
export interface WebPluginModule {
	readonly webPlugins: Readonly<Record<string, WebPluginSpec>>
}

/** Declares the specs a package's `./web` entry exports as `webPlugins`. */
export function defineWebPlugins<const T extends Readonly<Record<string, WebPluginSpec>>>(
	webPlugins: T,
): Readonly<T> {
	return Object.freeze(webPlugins)
}

export function isWebPluginModule(value: unknown): value is WebPluginModule {
	if (typeof value !== 'object' || value === null) return false
	const plugins: unknown = Reflect.get(value, 'webPlugins')
	return typeof plugins === 'object' && plugins !== null && !Array.isArray(plugins)
}

export interface RegisteredWebPluginEntry {
	readonly id: string
	readonly spec: WebPluginSpec
}

export interface WebPluginRuntimeValue {
	readonly epoch: number
	readonly plugins: readonly RegisteredWebPluginEntry[]
	readonly pluginConfigs: Readonly<Record<string, unknown>>
	readonly forum: Readonly<Record<string, unknown>>
}

const DEFAULT_RUNTIME_VALUE: WebPluginRuntimeValue = Object.freeze({
	epoch: 1,
	plugins: Object.freeze([]),
	pluginConfigs: Object.freeze({}),
	forum: Object.freeze({}),
})

export const WebPluginContext: Context<WebPluginRuntimeValue> =
	createContext<WebPluginRuntimeValue>(DEFAULT_RUNTIME_VALUE)

export function WebPluginProvider(props: {
	readonly value: WebPluginRuntimeValue
	readonly children: ReactNode
}): ReactNode {
	return createElement(WebPluginContext.Provider, { value: props.value }, props.children)
}

export function useForum(): Readonly<Record<string, unknown>> {
	return useContext(WebPluginContext).forum
}

export function usePluginConfig(pluginId: string): Readonly<Record<string, unknown>> | undefined {
	const cfg = useContext(WebPluginContext).pluginConfigs[pluginId]
	if (typeof cfg !== 'object' || cfg === null || Array.isArray(cfg)) return undefined
	return Object.fromEntries(Object.entries(cfg))
}

export interface PluginErrorBoundaryProps {
	readonly pluginId: string
	readonly fallback?: ReactNode
	readonly children?: ReactNode
}

export interface PluginErrorBoundaryState {
	readonly hasError: boolean
	readonly message?: string
}

export class PluginErrorBoundary extends Component<
	PluginErrorBoundaryProps,
	PluginErrorBoundaryState
> {
	constructor(props: PluginErrorBoundaryProps) {
		super(props)
		this.state = { hasError: false }
	}

	static getDerivedStateFromError(error: unknown): PluginErrorBoundaryState {
		return {
			hasError: true,
			message: error instanceof Error ? error.message : String(error),
		}
	}

	override componentDidCatch(_error: unknown, _info: ErrorInfo): void {
		// Errors remain contained in this boundary so core UI keeps rendering.
	}

	override render(): ReactNode {
		if (this.state.hasError) {
			return (
				this.props.fallback ??
				createElement(
					'div',
					{
						'data-plugin-error': this.props.pluginId,
						role: 'status',
					},
					`Plugin "${this.props.pluginId}" failed to render`,
				)
			)
		}
		return this.props.children ?? null
	}
}

export function PluginSlot(props: {
	readonly name: CoreSlot | (string & {})
	readonly slotProps?: Readonly<Record<string, unknown>>
	readonly fallback?: ReactNode
}): ReactNode {
	const { plugins } = useContext(WebPluginContext)
	const entries: ReactNode[] = []

	for (const entry of plugins) {
		const rawComponent = entry.spec.slots?.[props.name]
		if (typeof rawComponent !== 'function') continue
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- checked function component
		const SlotComponent = rawComponent as ComponentType<Readonly<Record<string, unknown>>>
		entries.push(
			createElement(
				PluginErrorBoundary,
				{ key: `${entry.id}:${props.name}`, pluginId: entry.id, fallback: props.fallback },
				createElement(
					Suspense,
					{ fallback: props.fallback ?? null },
					createElement(SlotComponent, props.slotProps ?? {}),
				),
			),
		)
	}

	return createElement('div', { 'data-plugin-slot': props.name }, ...entries)
}

export * from './web-host.ts'
