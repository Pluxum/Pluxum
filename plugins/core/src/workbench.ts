import type { BrandAssetKind } from '@pluxum/domain'
import type { RpcTarget } from 'capnweb'
import { workbench } from '@pluxel/workbench'

/** A category as the admin page lists it. */
export type AdminCategory = Readonly<{
	id: string
	slug: string
	name: string
	description: string
	position: number
	threadCount: number
	postCount: number
	/** How many role grants apply only inside it. */
	overrides: number
	/** How many scoped role assignments exist inside it. */
	scopedMembers: number
}>

export type AdminCategoryInput = Readonly<{
	name: string
	/** Empty: derived from the name. */
	slug: string
	description: string
}>

export type AdminUserScopedRole = Readonly<{ roleId: string; categoryId: string }>

export type AdminUser = Readonly<{
	id: string
	number: number
	handle: string
	displayName: string
	createdAt: string
	/** Global assigned roles (unexpired), weakest first. */
	roles: readonly string[]
	/** Category-scoped assigned roles (unexpired). */
	scopedRoles: readonly AdminUserScopedRole[]
}>

export type AdminUserPage = Readonly<{
	items: readonly AdminUser[]
	total: number
	page: number
	pageSize: number
}>

export type AdminUserQuery = Readonly<{
	query: string
	page: number
	roleId: string | null
}>

/** A grant as the admin page shows and sets it; `value` null removes it. */
export type AdminGrant = Readonly<{
	node: string
	categoryId: string | null
	value: boolean
	/** Account grants only. */
	expiresAt: string | null
}>
export type AdminGrantChange = Readonly<{
	node: string
	categoryId: string | null
	value: boolean | null
	expiresAt: string | null
}>

export type AdminGrantBatchItem = Readonly<{
	roleId: string
	change: AdminGrantChange
}>

export type AdminRoleDetail = Readonly<{
	id: string
	name: string
	description: string
	weight: number
	parents: readonly string[]
	color: string | null
	badge: boolean
	builtIn: boolean
	memberCount: number
	grants: readonly AdminGrant[]
}>

export type AdminRoleInput = Readonly<{
	/** Empty string auto-derives an ID on creation. */
	id: string
	name: string
	description: string
	weight: number
	parents: readonly string[]
	color: string | null
	badge: boolean
}>

export type AdminPermissionNode = Readonly<{
	node: string
	label: string
	description: string
	/** The weakest built-in role holding it by default; null for none. */
	default: string | null
	contextual: boolean
	guestAllowed: boolean
}>

export type AdminPermissionGroup = Readonly<{
	id: string
	label: string
	nodes: readonly AdminPermissionNode[]
}>

/** Everything the roles tab draws. */
export type AdminRolesView = Readonly<{
	roles: readonly AdminRoleDetail[]
	groups: readonly AdminPermissionGroup[]
	categories: readonly Readonly<{ id: string; name: string }>[]
	weightRange: Readonly<{ min: number; max: number }>
}>

export type AdminUserRole = Readonly<{
	roleId: string
	categoryId: string | null
	expiresAt: string | null
}>

export type AdminUserPermissions = Readonly<{
	roles: readonly AdminUserRole[]
	grants: readonly AdminGrant[]
}>

export type AdminUserRoleChange = Readonly<{
	userId: string
	roleId: string
	categoryId: string | null
	granted: boolean
	/** When granting: ISO time it lapses, or null for never. */
	expiresAt: string | null
}>

export type AdminRoleMember = Readonly<{
	userId: string
	handle: string
	displayName: string
	number: number
	categoryId: string | null
	expiresAt: string | null
}>

export type AdminCategoryMember = AdminRoleMember & Readonly<{ roleId: string }>

export type AdminPermissionCheckTarget =
	| Readonly<{ kind: 'guest' }>
	| Readonly<{ kind: 'user'; userId: string }>
	| Readonly<{ kind: 'role'; roleId: string }>

export type AdminPermissionTraceStep = Readonly<{
	tier: string
	label: string
	value: boolean
	decided: boolean
}>

export type AdminPermissionCheck = Readonly<{
	allowed: boolean
	grantValue: boolean
	policyBlocked: boolean
	/** Which grant decided, in words. */
	reason: string
	trace: readonly AdminPermissionTraceStep[]
}>

/** What a change answers: done, or why not (shown to the operator as is). */
export type AdminResult = Readonly<{ ok: true }> | Readonly<{ ok: false; message: string }>

/** One brand image slot on the admin page: what is uploaded there, if anything. */
export type AdminBrandAsset = Readonly<{
	kind: BrandAssetKind
	/** Forum-relative URL of the uploaded image; null shows the built-in one. */
	url: string | null
	type: string | null
	size: number | null
	/** Accepted types and size, for the file picker and its hint. */
	accept: readonly string[]
	maxBytes: number
}>

/** The forum admin page's API; every method acts as a forum admin. */
export interface ForumAdminApi extends RpcTarget {
	categoriesDto(): Promise<readonly AdminCategory[]>
	createCategoryDto(input: AdminCategoryInput): Promise<AdminResult>
	updateCategoryDto(categoryId: string, input: AdminCategoryInput): Promise<AdminResult>
	deleteCategoryDto(categoryId: string): Promise<AdminResult>
	moveCategoryDto(categoryId: string, direction: 'up' | 'down'): Promise<AdminResult>
	usersDto(input: AdminUserQuery): Promise<AdminUserPage>
	rolesDto(): Promise<AdminRolesView>
	createRoleDto(input: AdminRoleInput): Promise<AdminResult>
	updateRoleDto(roleId: string, input: AdminRoleInput): Promise<AdminResult>
	deleteRoleDto(roleId: string): Promise<AdminResult>
	setRoleGrantDto(roleId: string, change: AdminGrantChange): Promise<AdminResult>
	setRoleGrantsBatchDto(items: readonly AdminGrantBatchItem[]): Promise<AdminResult>
	roleMembersDto(roleId: string): Promise<readonly AdminRoleMember[]>
	categoryMembersDto(categoryId: string): Promise<readonly AdminCategoryMember[]>
	userPermissionsDto(userId: string): Promise<AdminUserPermissions | null>
	setUserRoleDto(input: AdminUserRoleChange): Promise<AdminResult>
	setUserGrantDto(userId: string, change: AdminGrantChange): Promise<AdminResult>
	/** Whether the target holds `node`, why, and the full evaluation trace. */
	checkPermissionDto(
		target: AdminPermissionCheckTarget,
		node: string,
		categoryId: string | null,
	): Promise<AdminPermissionCheck>
	brandDto(): Promise<readonly AdminBrandAsset[]>
	/**
	 * Sends one chunk of an image of `total` bytes, in order from offset 0. The last chunk
	 * stores the image; an earlier one answers ok once it is held.
	 */
	uploadBrandDto(
		kind: BrandAssetKind,
		total: number,
		offset: number,
		chunk: Uint8Array,
	): Promise<AdminResult>
	removeBrandDto(kind: BrandAssetKind): Promise<AdminResult>
}

export const ForumCoreWorkbench = workbench.define(import.meta.url, {
	admin: workbench.view<ForumAdminApi>({
		renderer: './ui/admin.tsx',
		placement: {
			kind: 'route',
			path: '/forum',
			title: '论坛管理',
			icon: 'users',
			navigation: { label: '论坛管理', group: { id: 'forum-core', label: '核心与治理' } },
			order: 10,
		},
	}),
})
