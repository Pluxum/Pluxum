// Wire contract of `/api/forum/admin/*`: site settings, categories, accounts, roles and grants.
// Every route needs `admin.access`; each change also checks its own node in the core.
import type { BrandAssetKind, CategoryKind } from './dto.ts'
import type { PermissionResolution } from './permissions.ts'

/** A category as the admin page lists it. */
export type AdminCategoryDto = Readonly<{
	id: string
	slug: string
	name: string
	description: string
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

/** A grant to set; `value` null removes it. */
export type AdminGrantChange = Readonly<{
	node: string
	categoryId: string | null
	value: boolean | null
	expiresAt?: string | null
}>

export type AdminRoleDto = Readonly<{
	id: string
	name: string
	description: string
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
	description: string
	/** The weakest built-in role holding it by default; null for none. */
	default: string | null
	contextual: boolean
	guestAllowed: boolean
}>

/** Everything the roles page draws. */
export type AdminRolesDto = Readonly<{
	roles: readonly AdminRoleDto[]
	groups: readonly Readonly<{
		id: string
		label: string
		nodes: readonly AdminPermissionNodeDto[]
	}>[]
	categories: readonly Readonly<{ id: string; name: string }>[]
	weightRange: Readonly<{ min: number; max: number }>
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
}>

/** Whose permission a check simulates. A role is checked as a member who holds it. */
export type AdminPermissionCheckTarget =
	| Readonly<{ kind: 'guest' }>
	| Readonly<{ kind: 'user'; userId: string }>
	| Readonly<{ kind: 'role'; roleId: string }>

/**
 * The outcome of a simulated check. `resolution` is what the grants say, with the full trace;
 * `allowed` is the final answer after policies (bans, hidden categories, guest limits).
 */
export type AdminPermissionCheckDto = Readonly<{
	allowed: boolean
	resolution: PermissionResolution
}>

export type AdminBrandAssetDto = Readonly<{
	kind: BrandAssetKind
	url: string | null
	type: string | null
	size: number | null
	accept: readonly string[]
	maxBytes: number
}>
