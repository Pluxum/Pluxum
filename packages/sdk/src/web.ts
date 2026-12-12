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
