import {
	BRAND_ASSET_KINDS,
	BRAND_UPLOAD_CHUNK_BYTES,
	GUEST,
	isBrandAssetKind,
	ROLE_WEIGHT_MAX,
	ROLE_WEIGHT_MIN,
	type BrandAssetKind,
	type PermissionGrant,
	type PermissionResolution,
	type Principal,
} from '@pluxum/domain'
import { assertWorkbenchDto } from '@pluxel/workbench/server'
import { RpcTarget } from 'capnweb'
import { BRAND_ASSET_RULES } from './brand'
import type { ForumCorePlugin } from './index'
import type {
	AdminBrandAsset,
	AdminCategory,
	AdminCategoryInput,
	AdminGrant,
	AdminGrantChange,
	AdminPermissionCheck,
	AdminResult,
	AdminRoleInput,
	AdminRolesView,
	AdminUserPage,
	AdminUserPermissions,
	AdminUserQuery,
	AdminUserRoleChange,
	ForumAdminApi,
} from './workbench'

/**
 * Who the Workbench admin page acts as. Workbench is an operator tool reachable only on the
 * internal network, so its operator holds the forum's admin role without being a forum account.
 */
export const WORKBENCH_OPERATOR: Principal = Object.freeze({
	userId: null,
	roles: Object.freeze(['admin'] as const),
})

const ID = /^[0-9a-f-]{36}$/i

/** Browser input is untyped at runtime, whatever the API's TypeScript signature says. */
function isId(value: unknown): value is string {
	return typeof value === 'string' && ID.test(value)
}

function text(value: unknown, max: number): string | null {
	return typeof value === 'string' && value.length <= max ? value : null
}

function failed(message: string): AdminResult {
	return { ok: false, message }
}

/** One open of the admin page. Inputs come from the browser, so every method checks them. */
export class ForumAdminTarget extends RpcTarget implements ForumAdminApi {
	/** The image being uploaded on this page, chunk by chunk. */
	private upload: { kind: BrandAssetKind; bytes: Uint8Array; received: number } | null = null

	constructor(private readonly core: ForumCorePlugin) {
		super()
	}

	async brandDto(): Promise<readonly AdminBrandAsset[]> {
		const site = this.core.site()
		const list = BRAND_ASSET_KINDS.map((kind) => {
			const meta = this.core.brandAssetMeta(kind)
			return {
				kind,
				url: site.brand[kind],
				type: meta?.type ?? null,
				size: meta?.size ?? null,
				accept: [...BRAND_ASSET_RULES[kind].types],
				maxBytes: BRAND_ASSET_RULES[kind].maxBytes,
			}
		})
		assertWorkbenchDto(list, 'Forum brand images')
		return list
	}

	async uploadBrandDto(
		kind: BrandAssetKind,
		total: number,
		offset: number,
		chunk: Uint8Array,
	): Promise<AdminResult> {
		if (!isBrandAssetKind(kind)) return failed('未知的图片位置。')
		if (!(chunk instanceof Uint8Array) || chunk.byteLength > BRAND_UPLOAD_CHUNK_BYTES)
			return failed('上传的数据不对，请重试。')
		const maxBytes = BRAND_ASSET_RULES[kind].maxBytes
		if (!Number.isSafeInteger(total) || total <= 0) return failed('文件是空的。')
		if (total > maxBytes) return failed(`文件太大，最多 ${Math.round(maxBytes / 1024)} KB。`)
		if (offset === 0) this.upload = { kind, bytes: new Uint8Array(total), received: 0 }
		const upload = this.upload
		if (
			!upload ||
			upload.kind !== kind ||
			upload.bytes.byteLength !== total ||
			offset !== upload.received ||
			offset + chunk.byteLength > total
		) {
			this.upload = null
			return failed('上传中断了，请重新选择文件。')
		}
		upload.bytes.set(chunk, offset)
		upload.received += chunk.byteLength
		if (upload.received < total) return { ok: true }
		this.upload = null
		const refused = await this.core.setBrandAsset(kind, upload.bytes)
		return refused ? failed(refused) : { ok: true }
	}

	async removeBrandDto(kind: BrandAssetKind): Promise<AdminResult> {
		if (!isBrandAssetKind(kind)) return failed('未知的图片位置。')
		await this.core.removeBrandAsset(kind)
		return { ok: true }
	}

	async categoriesDto(): Promise<readonly AdminCategory[]> {
		const overrides = new Map<string, number>()
		for (const role of this.core.roleDetails(WORKBENCH_OPERATOR).unwrapOr([])) {
			for (const grant of role.grants) {
				if (grant.categoryId !== null) {
					overrides.set(grant.categoryId, (overrides.get(grant.categoryId) ?? 0) + 1)
				}
			}
		}
		const list = (await this.core.listCategories(WORKBENCH_OPERATOR)).map((category) => ({
			id: category.id,
			slug: category.slug,
			name: category.name,
			description: category.description,
			position: category.position,
			threadCount: category.threadCount,
			postCount: category.postCount,
			overrides: overrides.get(category.id) ?? 0,
		}))
		assertWorkbenchDto(list, 'Forum categories')
		return list
	}

	async createCategoryDto(input: AdminCategoryInput): Promise<AdminResult> {
		const fields = this.categoryInput(input)
		if (fields === null) return failed('输入无效')
		const existing = await this.core.listCategories(WORKBENCH_OPERATOR)
		const position = Math.max(0, ...existing.map((category) => category.position)) + 10
		const created = await this.core.createCategory(WORKBENCH_OPERATOR, {
			name: fields.name,
			...(fields.slug === '' ? {} : { slug: fields.slug }),
			description: fields.description,
			position,
		})
		return created.isOk() ? { ok: true } : failed(created.error.message)
	}

	async updateCategoryDto(categoryId: string, input: AdminCategoryInput): Promise<AdminResult> {
		const fields = this.categoryInput(input)
		if (fields === null || !isId(categoryId)) return failed('输入无效')
		const updated = await this.core.updateCategory(WORKBENCH_OPERATOR, categoryId, {
			name: fields.name,
			...(fields.slug === '' ? {} : { slug: fields.slug }),
			description: fields.description,
		})
		return updated.isOk() ? { ok: true } : failed(updated.error.message)
	}

	async deleteCategoryDto(categoryId: string): Promise<AdminResult> {
		if (!isId(categoryId)) return failed('输入无效')
		const removed = await this.core.deleteCategory(WORKBENCH_OPERATOR, categoryId)
		return removed.isOk() ? { ok: true } : failed(removed.error.message)
	}

	/** Swaps a category with its neighbour, then renumbers every position 10, 20, 30, ... */
	async moveCategoryDto(categoryId: string, direction: 'up' | 'down'): Promise<AdminResult> {
		if (!isId(categoryId) || (direction !== 'up' && direction !== 'down')) {
			return failed('输入无效')
		}
		const order = [...(await this.core.listCategories(WORKBENCH_OPERATOR))]
		const index = order.findIndex((category) => category.id === categoryId)
		if (index === -1) return failed('版块不存在')
		const target = direction === 'up' ? index - 1 : index + 1
		if (target < 0 || target >= order.length) return { ok: true }
		const moved = order[index]
		order[index] = order[target]!
		order[target] = moved
		const results = await Promise.all(
			order.flatMap((category, i) => {
				const position = (i + 1) * 10
				return category.position === position
					? []
					: [this.core.updateCategory(WORKBENCH_OPERATOR, category.id, { position })]
			}),
		)
		const error = results.find((result) => result.isErr())
		return error?.isErr() ? failed(error.error.message) : { ok: true }
	}

	async usersDto(input: AdminUserQuery): Promise<AdminUserPage> {
		const query = text(input?.query, 64) ?? ''
		const page = Number.isSafeInteger(input?.page) && input.page >= 1 ? input.page : 1
		const result = await this.core.listUsers({ query, page, pageSize: 20 })
		const dto: AdminUserPage = {
			items: result.items.map((user) => ({ ...user, roles: [...user.roles] })),
			total: result.total,
			page: result.page,
			pageSize: result.pageSize,
		}
		assertWorkbenchDto(dto, 'Forum users')
		return dto
	}

	// ── Roles ───────────────────────────────────────────────────────────────────────────────

	async rolesDto(): Promise<AdminRolesView> {
		const roles = this.core.roleDetails(WORKBENCH_OPERATOR).unwrapOr([])
		const categories = await this.core.listCategories(WORKBENCH_OPERATOR)
		const dto: AdminRolesView = {
			roles: roles.map((role) => ({
				id: role.id,
				name: role.name,
				description: role.description,
				weight: role.weight,
				parents: [...role.parents],
				color: role.color,
				badge: role.badge,
				builtIn: role.builtIn,
				grants: role.grants.map(grantDto),
			})),
			groups: this.core.permissionGroups().map((group) => ({
				id: group.id,
				label: group.label,
				nodes: group.nodes.map((node) => ({
					node: node.node,
					label: node.label,
					description: node.description ?? '',
					default: node.default,
					contextual: node.contextual,
				})),
			})),
			categories: categories.map(({ id, name }) => ({ id, name })),
			weightRange: { min: ROLE_WEIGHT_MIN, max: ROLE_WEIGHT_MAX },
		}
		assertWorkbenchDto(dto, 'Forum roles')
		return dto
	}

	async createRoleDto(input: AdminRoleInput): Promise<AdminResult> {
		const fields = roleInput(input)
		if (fields === null) return failed('输入无效')
		const created = await this.core.createRole(WORKBENCH_OPERATOR, fields)
		return created.isOk() ? { ok: true } : failed(created.error.message)
	}

	async updateRoleDto(roleId: string, input: AdminRoleInput): Promise<AdminResult> {
		const fields = roleInput(input)
		if (fields === null || typeof roleId !== 'string') return failed('输入无效')
		const builtIn = this.core
			.roleDetails(WORKBENCH_OPERATOR)
			.unwrapOr([])
			.find((role) => role.id === roleId)?.builtIn
		const { id: _id, weight, parents, ...rest } = fields
		const updated = await this.core.updateRole(
			WORKBENCH_OPERATOR,
			roleId,
			builtIn ? rest : { ...rest, weight, parents },
		)
		return updated.isOk() ? { ok: true } : failed(updated.error.message)
	}

	async deleteRoleDto(roleId: string): Promise<AdminResult> {
		if (typeof roleId !== 'string') return failed('输入无效')
		const removed = await this.core.deleteRole(WORKBENCH_OPERATOR, roleId)
		return removed.isOk() ? { ok: true } : failed(removed.error.message)
	}

	async setRoleGrantDto(roleId: string, change: AdminGrantChange): Promise<AdminResult> {
		const grant = grantChange(change)
		if (grant === null || typeof roleId !== 'string') return failed('输入无效')
		const result = await this.core.setRoleGrant(WORKBENCH_OPERATOR, roleId, grant)
		return result.isOk() ? { ok: true } : failed(result.error.message)
	}

	async userPermissionsDto(userId: string): Promise<AdminUserPermissions | null> {
		if (!isId(userId)) return null
		const found = await this.core.userPermissions(WORKBENCH_OPERATOR, userId)
		if (found.isErr()) return null
		const dto: AdminUserPermissions = {
			roles: found.value.roles.map((role) => ({ ...role })),
			grants: found.value.grants.map(grantDto),
		}
		assertWorkbenchDto(dto, 'Forum user permissions')
		return dto
	}

	async setUserRoleDto(input: AdminUserRoleChange): Promise<AdminResult> {
		const userId = text(input?.userId, 64)
		const roleId = text(input?.roleId, 64)
		if (userId === null || !isId(userId) || roleId === null) return failed('输入无效')
		const expiresAt = input.expiresAt === null ? null : text(input.expiresAt, 64)
		const result = input.granted
			? await this.core.assignRole(WORKBENCH_OPERATOR, userId, roleId, expiresAt)
			: await this.core.unassignRole(WORKBENCH_OPERATOR, userId, roleId)
		return result.isOk() ? { ok: true } : failed(result.error.message)
	}

	async setUserGrantDto(userId: string, change: AdminGrantChange): Promise<AdminResult> {
		const grant = grantChange(change)
		if (grant === null || !isId(userId)) return failed('输入无效')
		const result = await this.core.setUserGrant(WORKBENCH_OPERATOR, userId, grant)
		return result.isOk() ? { ok: true } : failed(result.error.message)
	}

	async checkPermissionDto(
		userId: string | null,
		node: string,
		categoryId: string | null,
	): Promise<AdminPermissionCheck> {
		if (typeof node !== 'string' || (userId !== null && !isId(userId))) {
			return { allowed: false, reason: '输入无效' }
		}
		const context = categoryId !== null && isId(categoryId) ? categoryId : null
		const principal: Principal = userId === null ? GUEST : await this.core.principalOf(userId)
		const decided = this.core.explainPermission(principal, node, context)
		// The policy chain may still refuse what the grants allow (a ban, a lock).
		const allowed = this.core.can(principal, node, context === null ? {} : { categoryId: context })
		return { allowed, reason: this.reasonOf(decided, allowed) }
	}

	private reasonOf(decided: PermissionResolution, allowed: boolean): string {
		const roles = new Map(
			this.core
				.roleDetails(WORKBENCH_OPERATOR)
				.unwrapOr([])
				.map((role) => [role.id, role.name]),
		)
		const source = decided.source
		const grant =
			source === null
				? '没有任何角色或账号授予它'
				: source.kind === 'default'
					? `角色「${roles.get(source.roleId) ?? source.roleId}」的默认权限`
					: source.kind === 'user'
						? `账号自身的${scopeOf(source.categoryId)}授权 ${source.pattern}`
						: `角色「${roles.get(source.roleId) ?? source.roleId}」的${scopeOf(source.categoryId)}授权 ${source.pattern}`
		const verdict = decided.value ? '允许' : '拒绝'
		return allowed === decided.value
			? `${verdict}：${grant}`
			: `${verdict}：${grant}；但策略${allowed ? '放行' : '拒绝'}了它（例如封禁或版块不可见）`
	}

	private categoryInput(input: AdminCategoryInput): AdminCategoryInput | null {
		const name = text(input?.name, 200)
		const slug = text(input?.slug, 200)
		const description = text(input?.description, 2000)
		if (name === null || slug === null || description === null) return null
		return { name, slug: slug.trim(), description }
	}
}

const scopeOf = (categoryId: string | null) => (categoryId === null ? '全局' : '本版块')

function grantDto(grant: PermissionGrant): AdminGrant {
	return {
		node: grant.node,
		categoryId: grant.categoryId,
		value: grant.value,
		expiresAt: grant.expiresAt ?? null,
	}
}

/** Browser input, checked for shape; the core checks the values. */
function grantChange(change: AdminGrantChange): AdminGrantChange | null {
	if (change === null || typeof change !== 'object') return null
	const node = text(change.node, 130)
	if (node === null) return null
	if (change.categoryId !== null && !isId(change.categoryId)) return null
	if (change.value !== null && typeof change.value !== 'boolean') return null
	const expiresAt = change.expiresAt === null ? null : text(change.expiresAt, 64)
	if (change.expiresAt !== null && expiresAt === null) return null
	return { node, categoryId: change.categoryId, value: change.value, expiresAt }
}

function roleInput(input: AdminRoleInput): AdminRoleInput | null {
	if (input === null || typeof input !== 'object') return null
	const id = text(input.id, 64)
	const name = text(input.name, 64)
	const description = text(input.description, 400)
	if (id === null || name === null || description === null) return null
	if (
		!Array.isArray(input.parents) ||
		!input.parents.every((parent) => typeof parent === 'string')
	) {
		return null
	}
	if (input.color !== null && text(input.color, 16) === null) return null
	return {
		id,
		name,
		description,
		weight: input.weight,
		parents: [...input.parents],
		color: input.color,
		badge: input.badge,
	}
}
