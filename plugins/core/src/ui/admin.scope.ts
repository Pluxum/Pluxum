import { createWorkbenchRenderer } from '@pluxel/workbench/react'
import { BRAND_UPLOAD_CHUNK_BYTES, type BrandAssetKind } from '@pluxum/domain'
import { ForumCoreWorkbench } from '../workbench.ts'
import type {
	AdminCategoryInput,
	AdminGrantBatchItem,
	AdminGrantChange,
	AdminPermissionCheckTarget,
	AdminResult,
	AdminRoleInput,
	AdminUserQuery,
	AdminUserRoleChange,
} from '../workbench.ts'

export const adminScope = createWorkbenchRenderer(ForumCoreWorkbench.admin)

export const categoriesQuery = adminScope.query(({ api }) => ({
	queryKey: ['forum', 'categories'] as const,
	queryFn: () => api.categoriesDto(),
}))

export const createCategory = adminScope.mutation(({ api }) => ({
	mutationFn: (input: AdminCategoryInput) => api.createCategoryDto(input),
	workbench: { invalidates: [categoriesQuery] },
}))

export const updateCategory = adminScope.mutation(({ api }) => ({
	mutationFn: ({ id, input }: { id: string; input: AdminCategoryInput }) =>
		api.updateCategoryDto(id, input),
	workbench: { invalidates: [categoriesQuery] },
}))

export const deleteCategory = adminScope.mutation(({ api }) => ({
	mutationFn: (id: string) => api.deleteCategoryDto(id),
	workbench: { invalidates: [categoriesQuery] },
}))

export const moveCategory = adminScope.mutation(({ api }) => ({
	mutationFn: ({ id, direction }: { id: string; direction: 'up' | 'down' }) =>
		api.moveCategoryDto(id, direction),
	workbench: { invalidates: [categoriesQuery] },
}))

export const usersQuery = adminScope.queryFamily(({ api }, input: AdminUserQuery) => ({
	queryKey: ['forum', 'users', input.query, input.page, input.roleId] as const,
	queryFn: () => api.usersDto(input),
}))

export const rolesQuery = adminScope.query(({ api }) => ({
	queryKey: ['forum', 'roles'] as const,
	queryFn: () => api.rolesDto(),
}))

export const createRole = adminScope.mutation(({ api }) => ({
	mutationFn: (input: AdminRoleInput) => api.createRoleDto(input),
	workbench: { invalidates: [rolesQuery] },
}))

export const updateRole = adminScope.mutation(({ api }) => ({
	mutationFn: ({ id, input }: { id: string; input: AdminRoleInput }) =>
		api.updateRoleDto(id, input),
	workbench: { invalidates: [rolesQuery] },
}))

export const deleteRole = adminScope.mutation(({ api }) => ({
	mutationFn: (id: string) => api.deleteRoleDto(id),
	workbench: {
		invalidates: [
			rolesQuery,
			categoriesQuery,
			usersQuery.all(),
			roleMembersQuery.all(),
			categoryMembersQuery.all(),
		],
	},
}))

export const setRoleGrant = adminScope.mutation(({ api }) => ({
	mutationFn: ({ roleId, change }: { roleId: string; change: AdminGrantChange }) =>
		api.setRoleGrantDto(roleId, change),
	workbench: { invalidates: [rolesQuery, categoriesQuery] },
}))

export const setRoleGrantsBatch = adminScope.mutation(({ api }) => ({
	mutationFn: (items: readonly AdminGrantBatchItem[]) => api.setRoleGrantsBatchDto(items),
	workbench: { invalidates: [rolesQuery, categoriesQuery] },
}))

export const roleMembersQuery = adminScope.queryFamily(({ api }, roleId: string) => ({
	queryKey: ['forum', 'role-members', roleId] as const,
	queryFn: () => api.roleMembersDto(roleId),
}))

export const categoryMembersQuery = adminScope.queryFamily(({ api }, categoryId: string) => ({
	queryKey: ['forum', 'category-members', categoryId] as const,
	queryFn: () => api.categoryMembersDto(categoryId),
}))

export const userPermissionsQuery = adminScope.queryFamily(({ api }, userId: string) => ({
	queryKey: ['forum', 'user-permissions', userId] as const,
	queryFn: () => api.userPermissionsDto(userId),
}))

export const setUserRole = adminScope.mutation(({ api }) => ({
	mutationFn: (input: AdminUserRoleChange) => api.setUserRoleDto(input),
	workbench: {
		invalidates: [
			rolesQuery,
			categoriesQuery,
			usersQuery.all(),
			userPermissionsQuery.all(),
			roleMembersQuery.all(),
			categoryMembersQuery.all(),
		],
	},
}))

export const setUserGrant = adminScope.mutation(({ api }) => ({
	mutationFn: ({ userId, change }: { userId: string; change: AdminGrantChange }) =>
		api.setUserGrantDto(userId, change),
	workbench: { invalidates: [userPermissionsQuery.all()] },
}))

export const checkPermission = adminScope.mutation(({ api }) => ({
	mutationFn: ({
		target,
		node,
		categoryId,
	}: {
		target: AdminPermissionCheckTarget
		node: string
		categoryId: string | null
	}) => api.checkPermissionDto(target, node, categoryId),
}))

export const brandQuery = adminScope.query(({ api }) => ({
	queryKey: ['forum', 'brand'] as const,
	queryFn: () => api.brandDto(),
}))

/** Sends the file in order, chunk by chunk; the last chunk stores it. */
export const uploadBrand = adminScope.mutation(({ api }) => ({
	mutationFn: async ({
		kind,
		file,
	}: {
		kind: BrandAssetKind
		file: File
	}): Promise<AdminResult> => {
		const bytes = new Uint8Array(await file.arrayBuffer())
		if (bytes.byteLength === 0) return { ok: false, message: '文件是空的。' }
		// Each chunk must arrive after the one before it, so they are sent one at a time.
		const sendFrom = async (offset: number): Promise<AdminResult> => {
			if (offset >= bytes.byteLength) return { ok: true }
			const chunk = bytes.slice(offset, offset + BRAND_UPLOAD_CHUNK_BYTES)
			const result = await api.uploadBrandDto(kind, bytes.byteLength, offset, chunk)
			return result.ok ? sendFrom(offset + chunk.byteLength) : result
		}
		return sendFrom(0)
	},
	workbench: { invalidates: [brandQuery] },
}))

export const removeBrand = adminScope.mutation(({ api }) => ({
	mutationFn: (kind: BrandAssetKind) => api.removeBrandDto(kind),
	workbench: { invalidates: [brandQuery] },
}))
