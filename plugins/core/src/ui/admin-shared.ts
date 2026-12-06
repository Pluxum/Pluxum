import {
	compileModel,
	GUEST,
	isBuiltInRole,
	isNodeGuestEligible,
	resolvePermission,
	type PermissionGrant,
	type PermissionModel,
	type PermissionNodeDef,
	type PermissionSource,
	type Principal,
	type RoleDef,
} from '@pluxum/domain'
import type { AdminGrant, AdminResult, AdminRoleDetail, AdminRolesView } from '../workbench.ts'
import type { adminScope } from './admin.scope.ts'

export type Host = ReturnType<typeof adminScope.useWorkbench>['host']

/** Reports a change's outcome; true when it went through. */
export function report(host: Host, result: AdminResult, success: string): boolean {
	if (result.ok) {
		host.notify({ message: success, tone: 'success' })
		return true
	}
	host.notify({ message: result.message, tone: 'error' })
	return false
}

export function failure(host: Host, error: unknown) {
	host.notify({ message: error instanceof Error ? error.message : String(error), tone: 'error' })
}

export type ExpiryMode = 'forever' | '1d' | '7d' | '30d' | '90d' | 'custom'

export const EXPIRY_OPTIONS: readonly Readonly<{ value: ExpiryMode; label: string }>[] = [
	{ value: 'forever', label: '永久' },
	{ value: '1d', label: '1 天' },
	{ value: '7d', label: '7 天' },
	{ value: '30d', label: '30 天' },
	{ value: '90d', label: '90 天' },
	{ value: 'custom', label: '自定义时间' },
]

const DURATION_DAYS: Readonly<Partial<Record<ExpiryMode, number>>> = {
	'1d': 1,
	'7d': 7,
	'30d': 30,
	'90d': 90,
}

const DAY_MS = 86_400_000

/** Validates and converts an expiry preset/custom datetime into an ISO timestamp (or null). */
export function parseExpiryDraft(
	mode: ExpiryMode,
	customLocal: string,
): Readonly<{ ok: true; value: string | null }> | Readonly<{ ok: false; message: string }> {
	if (mode === 'forever') return { ok: true, value: null }
	const days = DURATION_DAYS[mode]
	if (days !== undefined) {
		return { ok: true, value: new Date(Date.now() + days * DAY_MS).toISOString() }
	}
	const trimmed = customLocal.trim()
	if (trimmed === '') return { ok: false, message: '请选择具体的到期时间。' }
	const time = new Date(trimmed).getTime()
	if (!Number.isFinite(time)) return { ok: false, message: '到期时间格式无效。' }
	if (time <= Date.now()) return { ok: false, message: '到期时间必须晚于现在。' }
	return { ok: true, value: new Date(time).toISOString() }
}

const pad2 = (n: number) => String(n).padStart(2, '0')

/** Converts an ISO timestamp to a `datetime-local` input value in the local timezone. */
export function toDateTimeLocal(iso: string | null): string {
	if (iso === null) return ''
	const d = new Date(iso)
	if (Number.isNaN(d.getTime())) return ''
	return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

export function formatTime(iso: string | null): string {
	return iso === null ? '永久' : new Date(iso).toLocaleString('zh-CN')
}

export type GrantOverride = Readonly<{
	roleId: string
	node: string
	categoryId: string | null
	value: boolean | null
}>

export function grantKey(roleId: string, node: string, categoryId: string | null): string {
	return `${roleId}|${categoryId ?? ''}|${node}`
}

export function applyGrantOverrides(
	roleId: string,
	grants: readonly AdminGrant[],
	overrides?: ReadonlyMap<string, GrantOverride>,
): PermissionGrant[] {
	const map = new Map<string, PermissionGrant>()
	for (const g of grants) {
		map.set(`${g.categoryId ?? ''}|${g.node}`, {
			node: g.node,
			categoryId: g.categoryId,
			value: g.value,
		})
	}
	if (overrides) {
		for (const item of overrides.values()) {
			if (item.roleId !== roleId) continue
			const key = `${item.categoryId ?? ''}|${item.node}`
			if (item.value === null) map.delete(key)
			else map.set(key, { node: item.node, categoryId: item.categoryId, value: item.value })
		}
	}
	return [...map.values()]
}

export function compileAdminModel(
	view: AdminRolesView,
	overrides?: ReadonlyMap<string, GrantOverride>,
): PermissionModel {
	const roles: RoleDef[] = view.roles.map((role) => ({
		id: role.id,
		weight: role.weight,
		parents: role.parents,
		grants: applyGrantOverrides(role.id, role.grants, overrides),
	}))
	const nodes: PermissionNodeDef[] = view.groups.flatMap((group) =>
		group.nodes.map((node) => ({
			node: node.node,
			label: node.label,
			description: node.description,
			default: node.default !== null && isBuiltInRole(node.default) ? node.default : null,
			contextual: node.contextual,
			guestAllowed: node.guestAllowed,
		})),
	)
	return compileModel(roles, nodes)
}

export type RoleNodePreview = Readonly<{
	value: boolean
	source: PermissionSource | null
	sourceText: string
	guestBlocked: boolean
}>

export function previewRoleNode(
	model: PermissionModel,
	roles: readonly AdminRoleDetail[],
	roleId: string,
	node: string,
	categoryId: string | null,
): RoleNodePreview {
	const def = model.nodes.get(node)
	if (roleId === 'guest' && !isNodeGuestEligible(def)) {
		return { value: false, source: null, sourceText: '游客不可用', guestBlocked: true }
	}
	const principal: Principal =
		roleId === 'guest'
			? GUEST
			: roleId === 'member'
				? { userId: '__preview__', roles: ['member'] }
				: { userId: '__preview__', roles: ['member', roleId] }
	const res = resolvePermission(model, principal, node, { categoryId })
	const roleNames = new Map(roles.map((r) => [r.id, r.name]))
	const nameOf = (id: string) => roleNames.get(id) ?? id
	let sourceText = '未授予'
	if (res.source !== null) {
		if (res.source.kind === 'default') {
			sourceText =
				res.source.roleId === roleId ? '自身默认' : `默认（${nameOf(res.source.roleId)}）`
		} else if (res.source.kind === 'role') {
			if (res.source.roleId === roleId) {
				if (res.source.categoryId === categoryId && res.source.pattern === node) {
					sourceText = '本项设置'
				} else if (res.source.categoryId !== categoryId) {
					sourceText =
						res.source.pattern === node ? '本角色全局' : `本角色全局 (${res.source.pattern})`
				} else {
					sourceText = `通配符 ${res.source.pattern}`
				}
			} else {
				const scopeHint = res.source.categoryId === null ? '全局' : '本版块'
				sourceText =
					res.source.pattern === node
						? `${nameOf(res.source.roleId)}（${scopeHint}）`
						: `${nameOf(res.source.roleId)}（${scopeHint} ${res.source.pattern}）`
			}
		}
	}
	return { value: res.value, source: res.source, sourceText, guestBlocked: false }
}

export type CategoryAccessBadge = Readonly<{
	label: string
	tone: 'blue' | 'orange' | 'red' | 'gray'
}>

const CORE_ACCESS_NODES = new Set(['category.view', 'thread.create', 'post.create'])

export function summarizeCategoryAccess(
	model: PermissionModel,
	roles: readonly AdminRoleDetail[],
	categoryId: string,
): CategoryAccessBadge[] {
	const badges: CategoryAccessBadge[] = []
	const can = (roleId: string, node: string) =>
		previewRoleNode(model, roles, roleId, node, categoryId).value
	const customRoles = roles.filter((r) => !r.builtIn)
	const customCan = (node: string) => customRoles.some((r) => can(r.id, node))

	// Visibility
	if (!can('guest', 'category.view')) {
		if (can('member', 'category.view')) {
			badges.push({ label: '仅登录可见', tone: 'blue' })
		} else if (can('moderator', 'category.view')) {
			badges.push({
				label: customCan('category.view') ? '版主及特定角色可见' : '仅版主可见',
				tone: 'orange',
			})
		} else if (can('admin', 'category.view')) {
			badges.push({
				label: customCan('category.view') ? '限特定角色可见' : '仅管理员可见',
				tone: 'red',
			})
		} else {
			badges.push({ label: '无人可见', tone: 'red' })
		}
	}

	// Thread creation
	if (!can('member', 'thread.create')) {
		if (can('moderator', 'thread.create')) {
			badges.push({
				label: customCan('thread.create') ? '版主及特定角色发帖' : '仅版主发帖',
				tone: 'orange',
			})
		} else if (can('admin', 'thread.create')) {
			badges.push({
				label: customCan('thread.create') ? '限特定角色发帖' : '仅管理员发帖',
				tone: 'orange',
			})
		} else {
			badges.push({ label: '禁止发帖', tone: 'red' })
		}
	}

	// Reply creation
	if (!can('member', 'post.create')) {
		if (can('moderator', 'post.create')) {
			badges.push({
				label: customCan('post.create') ? '版主及特定角色回复' : '仅版主回复',
				tone: 'orange',
			})
		} else if (can('admin', 'post.create')) {
			badges.push({
				label: customCan('post.create') ? '限特定角色回复' : '禁止普通回复',
				tone: 'red',
			})
		} else {
			badges.push({ label: '禁止回复', tone: 'red' })
		}
	}

	let extraOverrides = 0
	for (const role of roles) {
		for (const grant of role.grants) {
			if (grant.categoryId === categoryId && !CORE_ACCESS_NODES.has(grant.node)) {
				extraOverrides += 1
			}
		}
	}
	if (extraOverrides > 0) {
		badges.push({ label: `+${extraOverrides} 项覆盖`, tone: 'gray' })
	}

	return badges
}

export const ROLE_COLOR_SWATCHES = [
	'#e03131',
	'#e8590c',
	'#f08c00',
	'#2f9e44',
	'#0c8599',
	'#1971c2',
	'#6741d9',
	'#868e96',
] as const

export const IMPLIED_ROLES = new Set(['guest', 'member'])

export const ADMIN_PROTECTED_NODES = new Set([
	'*',
	'roles.manage',
	'roles.*',
	'category.view',
	'category.*',
])

export const WEIGHT_PRESETS = [
	{ value: '100', label: '普通身份 · 权重 100（与成员同级，如 VIP / 认证）' },
	{ value: '50', label: '受限身份 · 权重 50（低于成员，用于限制权限）' },
	{ value: '300', label: '协管 / 版务 · 权重 300（高于成员，低于版主）' },
	{ value: '700', label: '高级管理 · 权重 700（高于版主，低于管理员）' },
	{ value: 'custom', label: '自定义权重数值 (0–999)' },
] as const

export function presetForWeight(weight: number): string {
	if (weight === 100 || weight === 50 || weight === 300 || weight === 700) return String(weight)
	return 'custom'
}
