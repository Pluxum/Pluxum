// Wire contract of `/api/forum/admin/*`: site settings, categories, accounts, roles and grants.
// Every route needs `admin.access`; each change also checks its own node in the core.
import type { BrandAssetKind, CategoryKind } from './dto.ts'
import type { CategoryI18n, LocalizedStrings, RoleI18n } from './locales.ts'
import type { PermissionResolution } from './permissions.ts'

/** A category as the admin page lists it. */
export type AdminCategoryDto = Readonly<{
	id: string
	slug: string
	name: string
	description: string
	i18n: CategoryI18n
	/** The stream holds notes and keeps its place; only boards are reordered. */
	kind: CategoryKind
	position: number
	threadCount: number
	postCount: number
	/** Role grants that apply only inside it. */
	overrides: number
	/** Unexpired role assignments scoped to it. */
	scopedMembers: number
}>

export type AdminUserDto = Readonly<{
	id: string
	number: number
	handle: string
	displayName: string
	createdAt: string
	/** Unexpired global roles, weakest first. */
	roles: readonly string[]
	/** Unexpired category-scoped roles. */
	scopedRoles: readonly Readonly<{ roleId: string; categoryId: string }>[]
}>

export type AdminUserPageDto = Readonly<{
	items: readonly AdminUserDto[]
	total: number
	page: number
	pageSize: number
}>

/** A stored grant; `expiresAt` is set only on account grants. */
export type AdminGrantDto = Readonly<{
	node: string
	categoryId: string | null
	value: boolean
	expiresAt: string | null
}>

export type AdminRoleDto = Readonly<{
	id: string
	name: string
	description: string
	i18n: RoleI18n
	weight: number
	parents: readonly string[]
	color: string | null
	badge: boolean
	builtIn: boolean
	memberCount: number
	grants: readonly AdminGrantDto[]
}>

export type AdminPermissionNodeDto = Readonly<{
	node: string
	label: string
	labelI18n?: LocalizedStrings
	description: string
	descriptionI18n?: LocalizedStrings
	/** The weakest built-in role holding it by default; null for none. */
	default: string | null
	contextual: boolean
	guestAllowed: boolean
}>

/**
 * What the viewer may change, so pages leave out or disable the rest. The API checks every change
 * by the same rules.
 */
export type AdminViewerDto = Readonly<{
	/** An administrator may change everything; `held` is then empty. */
	admin: boolean
	/** Roles whose settings, grants and members the viewer may change. */
	editable: readonly string[]
	/** Roles the viewer may hand out, or let another role inherit. */
	assignable: readonly string[]
	/** The most a role made or changed by the viewer may weigh. */
	maxWeight: number
	/** Nodes the viewer holds and so may grant, by category ID; `''` is the whole site. */
	held: Readonly<Record<string, readonly string[]>>
}>

/** Everything the roles page draws. */
export type AdminRolesDto = Readonly<{
	roles: readonly AdminRoleDto[]
	groups: readonly Readonly<{
		id: string
		label: string
		labelI18n?: LocalizedStrings
		nodes: readonly AdminPermissionNodeDto[]
	}>[]
	categories: readonly Readonly<{ id: string; name: string; i18n?: CategoryI18n }>[]
	weightRange: Readonly<{ min: number; max: number }>
	viewer: AdminViewerDto
}>

export type AdminRoleMemberDto = Readonly<{
	userId: string
	handle: string
	displayName: string
	number: number
	categoryId: string | null
	expiresAt: string | null
}>

export type AdminCategoryMemberDto = AdminRoleMemberDto & Readonly<{ roleId: string }>

export type AdminUserPermissionsDto = Readonly<{
	roles: readonly Readonly<{
		roleId: string
		categoryId: string | null
		expiresAt: string | null
	}>[]
	grants: readonly AdminGrantDto[]
	/** Whether the viewer outranks the account and so may change these. */
	manageable: boolean
}>

/** Whose permission a check simulates. A role is checked as a member who holds it. */
export type AdminPermissionCheckTarget =
	| Readonly<{ kind: 'guest' }>
	| Readonly<{ kind: 'user'; userId: string }>
	| Readonly<{ kind: 'role'; roleId: string }>

/**
 * One node of a simulated check. `resolution` is what the grants say, with the full trace;
 * `allowed` is the final answer after policies (bans, hidden categories, guest limits).
 */
export type AdminPermissionResultDto = Readonly<{
	node: string
	allowed: boolean
	resolution: PermissionResolution
}>

/** Every registered node for one target; inside a category only the contextual ones. */
export type AdminPermissionCheckDto = Readonly<{
	/** What the target acts with: roles everywhere, roles inside one category, its own grants. */
	subject: Readonly<{
		roles: readonly string[]
		scopedRoles: readonly Readonly<{ roleId: string; categoryId: string }>[]
		grantCount: number
	}>
	results: readonly AdminPermissionResultDto[]
}>

export type AdminBrandAssetDto = Readonly<{
	kind: BrandAssetKind
	url: string | null
	type: string | null
	size: number | null
	accept: readonly string[]
	maxBytes: number
}>
