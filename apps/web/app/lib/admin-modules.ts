// How the admin area presents modules: one page each, with one switch.

import {
	BadgeCheck,
	Bell,
	BellRing,
	Bookmark,
	Bot,
	Braces,
	Coins,
	Database,
	FileText,
	Flame,
	GitFork,
	Globe,
	Highlighter,
	Image,
	KeyRound,
	Mail,
	MessageSquare,
	MessagesSquare,
	Network,
	Newspaper,
	PanelBottom,
	Paperclip,
	Puzzle,
	Quote,
	Radio,
	Search,
	Shapes,
	Shield,
	Tag,
	Timer,
	UserPlus,
	UserRound,
	type LucideIcon,
} from 'lucide-react'

import {
	extractPluginConfigDefaults,
	isPlainObject,
	type AdminPluginRecord,
	type JsonSchemaProperty,
	type PluginConfigSchema,
} from './admin-p4'
import { getPluginMeta, PLUGIN_CATALOG, type PluginCategory } from './admin-catalog'

/** The forum core has the site and board pages instead of a module page of its own. */
export const CORE_MODULE = 'core'

const ICONS: Readonly<Record<string, LucideIcon>> = {
	'host-ingress': Network,
	api: Braces,
	auth: KeyRound,
	accounts: UserRound,
	cache: Database,
	markdown: FileText,
	posts: MessageSquare,
	modes: Shapes,
	tags: Tag,
	collections: Bookmark,
	annotations: Highlighter,
	quotes: Quote,
	forks: GitFork,
	bounty: Coins,
	weather: Flame,
	search: Search,
	footer: PanelBottom,
	messages: MessagesSquare,
	follows: UserPlus,
	presence: Radio,
	moderation: Shield,
	rates: Timer,
	trust: BadgeCheck,
	notifications: Bell,
	mail: Mail,
	digest: Newspaper,
	push: BellRing,
	attachments: Paperclip,
	og: Image,
	activitypub: Globe,
	agents: Bot,
}

export const moduleIcon = (id: string): LucideIcon => ICONS[id] ?? Puzzle

/** The order of the groups modules start in; one the catalog does not know is under `other`. */
export const MODULE_GROUPS: readonly (PluginCategory | 'other')[] = [
	'content',
	'social',
	'notifications',
	'moderation',
	'media',
	'integrations',
	'other',
	'core',
]

/** What those groups are called until an admin renames them: English in every language. */
export const DEFAULT_GROUP_NAMES: Readonly<Record<PluginCategory | 'other', string>> = {
	content: 'Content',
	social: 'Social',
	notifications: 'Notifications',
	moderation: 'Moderation',
	media: 'Media',
	integrations: 'Integrations',
	other: 'Other',
	core: 'Core',
}

export const moduleGroup = (id: string): PluginCategory | 'other' =>
	getPluginMeta(id)?.category ?? 'other'

/** The order within a group: the catalog's. */
export const byModuleOrder = (a: Readonly<{ id: string }>, b: Readonly<{ id: string }>): number =>
	Object.keys(PLUGIN_CATALOG).indexOf(a.id) - Object.keys(PLUGIN_CATALOG).indexOf(b.id)

/** The package each built-in module ships in; several share one. */
const BUILTIN_PACKAGES: Readonly<Record<string, readonly string[]>> = {
	'@pluxum/runtime': ['host-ingress'],
	'@pluxum/core': ['core', 'auth', 'api', 'accounts', 'cache', 'markdown', 'footer'],
	'@pluxum/posts': [
		'posts',
		'annotations',
		'bounty',
		'collections',
		'forks',
		'quotes',
		'tags',
		'weather',
	],
	'@pluxum/modes': ['modes'],
	'@pluxum/search': ['search'],
	'@pluxum/social': ['follows', 'messages', 'presence'],
	'@pluxum/notifications': ['notifications', 'mail', 'digest', 'push'],
	'@pluxum/moderation': ['moderation', 'rates', 'trust'],
	'@pluxum/media': ['attachments', 'og'],
	'@pluxum/integrations': ['activitypub', 'agents'],
}

export const packageOf = (plugin: AdminPluginRecord): string | undefined =>
	plugin.installed?.packageName ??
	Object.keys(BUILTIN_PACKAGES).find((name) => BUILTIN_PACKAGES[name]?.includes(plugin.id))

/** Where a module is managed; what the core has is the site's own page. */
export const modulePath = (id: string): string =>
	id === CORE_MODULE ? '/admin/site' : `/admin/plugins/${encodeURIComponent(id)}`

/** Whether a setting names boards, so its page needs the list of them. */
export function hasBoardFields(
	schema: PluginConfigSchema | JsonSchemaProperty | null | undefined,
): boolean {
	if (!schema) return false
	return (
		('x-ui' in schema && schema['x-ui']?.widget === 'boards') ||
		Object.values(schema.properties ?? {}).some(hasBoardFields)
	)
}

/** The config field that is the module's own on/off, if it has one: the page's switch turns both. */
export const onFlagOf = (schema: PluginConfigSchema | null | undefined): string | undefined =>
	Object.entries(schema?.properties ?? {}).find(
		([, field]) => field['x-ui']?.moduleSwitch === true,
	)?.[0]

function deepMerge(
	base: Record<string, unknown>,
	over: Record<string, unknown>,
): Record<string, unknown> {
	const out: Record<string, unknown> = { ...base }
	for (const [key, entry] of Object.entries(over)) {
		const existing = out[key]
		out[key] = isPlainObject(entry) && isPlainObject(existing) ? deepMerge(existing, entry) : entry
	}
	return out
}

/** The stored config with the schema's defaults filled in. */
export function effectiveConfig(
	schema: PluginConfigSchema | null | undefined,
	stored: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
	return deepMerge(extractPluginConfigDefaults(schema), stored ?? {})
}

/** Whether what the module does is switched on. */
export function isModuleOn(plugin: AdminPluginRecord): boolean {
	const enabled = plugin.enabled ?? plugin.status !== 'stopped'
	const flag = onFlagOf(plugin.configSchema)
	if (flag === undefined) return enabled
	return enabled && effectiveConfig(plugin.configSchema, plugin.configValue)[flag] === true
}

/** What a module's status light says: green, yellow, red or grey. */
export type ModuleHealth = 'running' | 'attention' | 'error' | 'off'

export type ModuleProblem =
	| 'failed'
	| 'quarantined'
	| 'missing-deps'
	| 'not-started'
	| 'no-smtp'
	| 'no-api-key'

export function moduleProblem(plugin: AdminPluginRecord): ModuleProblem | undefined {
	if (plugin.status === 'failed' || plugin.status === 'quarantined') return plugin.status
	if (!isModuleOn(plugin)) return undefined
	if (plugin.status === 'missing-deps') return 'missing-deps'
	if (plugin.status === 'registered') return 'not-started'
	const config = effectiveConfig(plugin.configSchema, plugin.configValue)
	if (plugin.id === 'mail' && (!config.host || !config.fromAddress)) return 'no-smtp'
	if (
		plugin.id === 'agents' &&
		config.enableAiAssist === true &&
		!plugin.secretKeys?.includes('llm-api-key')
	) {
		return 'no-api-key'
	}
	return undefined
}

export function moduleHealth(plugin: AdminPluginRecord): ModuleHealth {
	const problem = moduleProblem(plugin)
	if (problem === 'failed' || problem === 'quarantined') return 'error'
	if (problem !== undefined) return 'attention'
	return isModuleOn(plugin) ? 'running' : 'off'
}
