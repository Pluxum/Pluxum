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
}>

export type AdminCategoryInput = Readonly<{
	name: string
	/** Empty: derived from the name. */
	slug: string
	description: string
}>

export type AdminUser = Readonly<{
	id: string
	number: number
	handle: string
	displayName: string
	createdAt: string
	/** Assigned roles (unexpired), weakest first. */
	roles: readonly string[]
}>

export type AdminUserPage = Readonly<{
	items: readonly AdminUser[]
	total: number
	page: number
	pageSize: number
}>

export type AdminUserQuery = Readonly<{ query: string; page: number }>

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

export type AdminRoleDetail = Readonly<{
	id: string
	name: string
	description: string
	weight: number
	parents: readonly string[]
	color: string | null
	badge: boolean
	builtIn: boolean
	grants: readonly AdminGrant[]
}>

export type AdminRoleInput = Readonly<{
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

export type AdminUserRole = Readonly<{ roleId: string; expiresAt: string | null }>

export type AdminUserPermissions = Readonly<{
	roles: readonly AdminUserRole[]
	grants: readonly AdminGrant[]
}>

export type AdminUserRoleChange = Readonly<{
	userId: string
	roleId: string
	granted: boolean
	/** When granting: ISO time it lapses, or null for never. */
	expiresAt: string | null
}>

export type AdminPermissionCheck = Readonly<{
	allowed: boolean
	/** Which grant decided, in words. */
	reason: string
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
	userPermissionsDto(userId: string): Promise<AdminUserPermissions | null>
	setUserRoleDto(input: AdminUserRoleChange): Promise<AdminResult>
	setUserGrantDto(userId: string, change: AdminGrantChange): Promise<AdminResult>
	/** Whether the account (or a guest, `userId` null) holds `node`, and why. */
	checkPermissionDto(
		userId: string | null,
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
			navigation: { label: '论坛管理', group: { id: 'forum', label: '论坛' } },
			order: 10,
		},
	}),
})
