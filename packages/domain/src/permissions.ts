// The forum's permission model, after LuckPerms: plugins declare permission nodes, roles hold
// grants of them (optionally only inside one category), roles inherit from roles, and an account
// may carry grants of its own. Resolution is a pure function of a compiled model and a principal,
// so every check stays synchronous; the core keeps the model and hands it in.

// ── Roles ────────────────────────────────────────────────────────────────────────────────────

/**
 * Built-in roles, weakest first. `guest` is everyone, `member` every account; both are implied
 * rather than assigned. Each inherits the one before it.
 */
export const BUILT_IN_ROLES = ['guest', 'member', 'moderator', 'admin'] as const
export type BuiltInRole = (typeof BUILT_IN_ROLES)[number]

/** A role's ID: a built-in role or a custom one (lowercase, `a-z0-9-`, 2–32 characters). */
export type RoleId = string
export const ROLE_ID = /^[a-z][a-z0-9-]{1,31}$/

export function isBuiltInRole(value: unknown): value is BuiltInRole {
	return BUILT_IN_ROLES.some((role) => role === value)
}

export function isRoleId(value: unknown): value is RoleId {
	return typeof value === 'string' && ROLE_ID.test(value)
}

/** Roles that are implied, never stored on an account. */
export function isImpliedRole(role: RoleId): boolean {
	return role === 'guest' || role === 'member'
}

/** Fixed weights of the built-in roles. Custom roles take a free weight in between. */
export const BUILT_IN_WEIGHTS: Readonly<Record<BuiltInRole, number>> = Object.freeze({
	guest: 0,
	member: 100,
	moderator: 500,
	admin: 1000,
})
export const BUILT_IN_PARENTS: Readonly<Record<BuiltInRole, readonly BuiltInRole[]>> =
	Object.freeze({ guest: [], member: ['guest'], moderator: ['member'], admin: ['moderator'] })
/** The weights a custom role may take (the built-in ones excluded). */
export const ROLE_WEIGHT_MIN = 1
export const ROLE_WEIGHT_MAX = 999

/** Who is acting. `userId` is null for guests (and for operator tools acting as a role). */
export type Principal = Readonly<{
	userId: string | null
	/** The roles held directly, implied ones included: `guest` alone, or `member` and up. */
	roles: readonly RoleId[]
	/** The account's own grants, checked before any role's. */
	grants?: readonly PermissionGrant[]
}>

export const GUEST: Principal = Object.freeze({
	userId: null,
	roles: Object.freeze<RoleId[]>(['guest']),
})

/** Whether the principal is an account (or acts with a role above `guest`). */
export function isSignedIn(principal: Principal): boolean {
	return principal.roles.some((role) => role !== 'guest')
}

// ── Nodes and grants ─────────────────────────────────────────────────────────────────────────

/** A permission node: dot-separated lowercase segments, e.g. `thread.edit.own`. */
export const PERMISSION_NODE = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*$/

export function isPermissionNode(value: unknown): value is string {
	return typeof value === 'string' && value.length <= 128 && PERMISSION_NODE.test(value)
}

/** What a grant may name: a node, every node under a prefix (`thread.*`), or all of them (`*`). */
export function isPermissionPattern(value: unknown): value is string {
	if (value === '*') return true
	if (typeof value !== 'string') return false
	return isPermissionNode(value.endsWith('.*') ? value.slice(0, -2) : value)
}

/** The patterns that match `node`, most specific first: `a.b`, `a.*`, `*`. */
export function patternsOf(node: string): string[] {
	const parts = node.split('.')
	const list = [node]
	for (let i = parts.length - 1; i >= 1; i--) list.push(`${parts.slice(0, i).join('.')}.*`)
	list.push('*')
	return list
}

/** One stored grant: `value` true allows, false denies. */
export type PermissionGrant = Readonly<{
	node: string
	value: boolean
	/** Only inside this category; null everywhere. */
	categoryId: string | null
	/** ISO time it lapses; absent or null never. Only account grants expire. */
	expiresAt?: string | null
}>

/** The weakest built-in role that holds a node unless told otherwise; null for none. */
export type PermissionDefault = BuiltInRole | null

/** A node as its plugin declares it. */
export type PermissionNodeDef = Readonly<{
	node: string
	/** Short Chinese name for the admin pages. */
	label: string
	description?: string
	default: PermissionDefault
	/** Whether a category may override it (checks inside a category look there first). */
	contextual: boolean
}>

/** A role with its inheritance and grants. */
export type RoleDef = Readonly<{
	id: RoleId
	weight: number
	parents: readonly RoleId[]
	grants: readonly PermissionGrant[]
}>

type GrantIndex = ReadonlyMap<string, boolean>
const keyOf = (pattern: string, categoryId: string | null) => `${categoryId ?? ''}|${pattern}`

/** What resolution reads: every role and node, indexed once. Build it with `compileModel`. */
export type PermissionModel = Readonly<{
	roles: ReadonlyMap<RoleId, RoleDef>
	nodes: ReadonlyMap<string, PermissionNodeDef>
	/** Each role's grants by category and pattern. */
	index: ReadonlyMap<RoleId, GrantIndex>
	/** Each role's inheritance closure, strongest first. */
	closure: ReadonlyMap<RoleId, readonly RoleDef[]>
}>

const builtInDef = (id: BuiltInRole): RoleDef => ({
	id,
	weight: BUILT_IN_WEIGHTS[id],
	parents: BUILT_IN_PARENTS[id],
	grants: [],
})

/**
 * Indexes roles and nodes for resolution. Built-in roles are always present with their fixed
 * weights and parents, whatever `roles` says of them (only their grants are taken). Parents that
 * do not exist and inheritance cycles are ignored rather than trusted.
 */
export function compileModel(
	roles: Iterable<RoleDef>,
	nodes: Iterable<PermissionNodeDef>,
): PermissionModel {
	const byId = new Map<RoleId, RoleDef>()
	for (const id of BUILT_IN_ROLES) byId.set(id, builtInDef(id))
	for (const role of roles) {
		byId.set(
			role.id,
			isBuiltInRole(role.id) ? { ...builtInDef(role.id), grants: role.grants } : role,
		)
	}
	const index = new Map<RoleId, GrantIndex>()
	for (const role of byId.values()) {
		const grants = new Map<string, boolean>()
		for (const grant of role.grants) grants.set(keyOf(grant.node, grant.categoryId), grant.value)
		index.set(role.id, grants)
	}
	const closure = new Map<RoleId, readonly RoleDef[]>()
	for (const role of byId.values()) {
		const seen = new Map<RoleId, RoleDef>()
		const visit = (current: RoleDef) => {
			if (seen.has(current.id)) return
			seen.set(current.id, current)
			for (const parent of current.parents) {
				const found = byId.get(parent)
				if (found) visit(found)
			}
		}
		visit(role)
		closure.set(role.id, byWeight([...seen.values()]))
	}
	const nodeMap = new Map<string, PermissionNodeDef>()
	for (const node of nodes) nodeMap.set(node.node, node)
	return { roles: byId, nodes: nodeMap, index, closure }
}

/** Strongest first; equal weights (never stored, but possible in hand-built models) by ID. */
function byWeight(roles: RoleDef[]): RoleDef[] {
	return roles.toSorted((a, b) => b.weight - a.weight || (a.id < b.id ? -1 : 1))
}

/** The principal's roles with everything they inherit, strongest first; unknown roles dropped. */
export function expandRoles(model: PermissionModel, roles: readonly RoleId[]): RoleDef[] {
	const seen = new Map<RoleId, RoleDef>()
	for (const id of roles) {
		for (const role of model.closure.get(id) ?? []) seen.set(role.id, role)
	}
	return byWeight([...seen.values()])
}

/** The weight of the principal's strongest role (`guest`: 0). */
export function topWeight(model: PermissionModel, principal: Principal): number {
	return expandRoles(model, principal.roles)[0]?.weight ?? 0
}

/** Whether `actor` stands strictly above `target` in role weight. */
export function outranks(model: PermissionModel, actor: Principal, target: Principal): boolean {
	return topWeight(model, actor) > topWeight(model, target)
}

const defaultRank = (role: BuiltInRole) => BUILT_IN_ROLES.indexOf(role)

/** Where a decision came from, for the admin page's permission check. */
export type PermissionSource =
	| Readonly<{ kind: 'user'; pattern: string; categoryId: string | null }>
	| Readonly<{ kind: 'role'; roleId: RoleId; pattern: string; categoryId: string | null }>
	| Readonly<{ kind: 'default'; roleId: BuiltInRole }>

export type PermissionResolution = Readonly<{ value: boolean; source: PermissionSource | null }>

export type ResolveOptions = Readonly<{
	/** The category the check happens in; ignored for nodes that are not contextual. */
	categoryId?: string | null
	/** For grant expiry; defaults to now. */
	now?: number
}>

/**
 * Whether the principal holds `node`. Layers are asked in order and the first that has an
 * opinion decides: the account's own grants, then each role from the strongest down. Within a
 * layer a grant inside the category beats a global one, and an exact node beats a wildcard.
 * A built-in role that has no stored opinion falls back to the node's declared default.
 * Nothing at all means no.
 */
export function resolvePermission(
	model: PermissionModel,
	principal: Principal,
	node: string,
	options: ResolveOptions = {},
): PermissionResolution {
	const def = model.nodes.get(node)
	const categoryId = def?.contextual === false ? null : (options.categoryId ?? null)
	const contexts = categoryId === null ? [null] : [categoryId, null]
	const patterns = patternsOf(node)

	const own = principal.grants ?? []
	if (own.length > 0) {
		const now = options.now ?? Date.now()
		for (const context of contexts) {
			for (const pattern of patterns) {
				const grant = own.find(
					(candidate) =>
						candidate.node === pattern &&
						candidate.categoryId === context &&
						(candidate.expiresAt == null || Date.parse(candidate.expiresAt) > now),
				)
				if (grant) {
					return { value: grant.value, source: { kind: 'user', pattern, categoryId: context } }
				}
			}
		}
	}

	for (const role of expandRoles(model, principal.roles)) {
		const index = model.index.get(role.id)
		for (const context of contexts) {
			for (const pattern of patterns) {
				const value = index?.get(keyOf(pattern, context))
				if (value !== undefined) {
					return { value, source: { kind: 'role', roleId: role.id, pattern, categoryId: context } }
				}
			}
		}
		if (
			def?.default != null &&
			isBuiltInRole(role.id) &&
			defaultRank(role.id) >= defaultRank(def.default)
		) {
			return { value: true, source: { kind: 'default', roleId: role.id } }
		}
	}
	return { value: false, source: null }
}

// ── Policies ─────────────────────────────────────────────────────────────────────────────────

/** The actions the forum core asks about; plugins ask about the nodes they register. */
export const FORUM_ACTIONS = [
	'category.view',
	'category.manage',
	'thread.view',
	'thread.create',
	'thread.edit',
	'thread.delete',
	'thread.moderate',
	'post.create',
	'post.edit',
	'post.delete',
	// Reacting to a post (a like). The feature itself lives in an extension plugin.
	'post.react',
	// Editing a user's profile (display name, avatar).
	'user.edit',
	// Managing roles, their grants and who holds them.
	'roles.manage',
] as const
export type ForumAction = (typeof FORUM_ACTIONS)[number]

export function isForumAction(value: unknown): value is ForumAction {
	return FORUM_ACTIONS.some((action) => action === value)
}

/** Facts about the target that policies may need; every field is optional by action. */
export type ForumResource = Readonly<{
	/** The category the action happens in: its overrides apply, and it must be visible. */
	categoryId?: string
	threadId?: string
	postId?: string
	/** Target user for profile operations. */
	userId?: string | null
	/** Author of the thread or post being changed. */
	authorId?: string | null
	/** Whether the containing thread is locked. */
	locked?: boolean
}>

export type PermissionRequest = Readonly<{
	principal: Principal
	/** A core action or a node a plugin registered. */
	action: string
	resource: ForumResource
	/** Whether the principal holds a node, in the resource's category. */
	has: (node: string) => boolean
}>

export type PolicyDecision = 'allow' | 'deny' | 'abstain'
export type PermissionPolicy = (request: PermissionRequest) => PolicyDecision

/**
 * Any deny wins; otherwise at least one policy must allow. No opinion at all means denied, so a
 * new action is closed until a policy explicitly opens it. A policy that throws counts as a deny.
 */
export function evaluatePolicies(
	policies: Iterable<PermissionPolicy>,
	request: PermissionRequest,
): boolean {
	let allowed = false
	for (const policy of policies) {
		let decision: PolicyDecision
		try {
			decision = policy(request)
		} catch {
			return false
		}
		if (decision === 'deny') return false
		if (decision === 'allow') allowed = true
	}
	return allowed
}

/** The nodes the forum core declares; the core registers them under `forum-core`. */
export const CORE_PERMISSION_NODES: readonly PermissionNodeDef[] = Object.freeze([
	{
		node: 'category.view',
		label: '查看版块',
		description: '看到版块及其中的主题',
		default: 'guest',
		contextual: true,
	},
	{
		node: 'category.manage',
		label: '管理版块',
		description: '新建、编辑、排序和删除版块',
		default: 'admin',
		contextual: false,
	},
	{ node: 'thread.create', label: '发布主题', default: 'member', contextual: true },
	{
		node: 'thread.edit.own',
		label: '编辑自己的主题',
		description: '主题锁定后不可',
		default: 'member',
		contextual: true,
	},
	{ node: 'thread.edit.any', label: '编辑任何主题', default: 'moderator', contextual: true },
	{
		node: 'thread.delete.own',
		label: '删除自己的主题',
		description: '主题锁定后不可',
		default: 'member',
		contextual: true,
	},
	{ node: 'thread.delete.any', label: '删除任何主题', default: 'moderator', contextual: true },
	{
		node: 'thread.moderate',
		label: '管理主题',
		description: '置顶、锁定、移动主题，并可在锁定的主题中回复',
		default: 'moderator',
		contextual: true,
	},
	{ node: 'post.create', label: '回复', default: 'member', contextual: true },
	{
		node: 'post.edit.own',
		label: '编辑自己的回复',
		description: '主题锁定后不可',
		default: 'member',
		contextual: true,
	},
	{ node: 'post.edit.any', label: '编辑任何回复', default: 'moderator', contextual: true },
	{
		node: 'post.delete.own',
		label: '删除自己的回复',
		description: '主题锁定后不可',
		default: 'member',
		contextual: true,
	},
	{ node: 'post.delete.any', label: '删除任何回复', default: 'moderator', contextual: true },
	{
		node: 'post.react',
		label: '回应帖子',
		description: '点赞等回应',
		default: 'member',
		contextual: true,
	},
	{ node: 'user.edit.own', label: '编辑自己的资料', default: 'member', contextual: false },
	{ node: 'user.edit.any', label: '编辑任何人的资料', default: 'admin', contextual: false },
	{
		node: 'roles.manage',
		label: '管理角色与权限',
		description: '只能管理权重低于自己的角色和账号，且只能授予自己拥有的权限（管理员不受限）',
		default: 'admin',
		contextual: false,
	},
] satisfies PermissionNodeDef[])

/** Actions that need an account: a guest never writes, whatever a grant says. */
const ACCOUNT_ACTIONS: ReadonlySet<string> = new Set([
	'thread.create',
	'thread.edit',
	'thread.delete',
	'post.create',
	'post.edit',
	'post.delete',
	'post.react',
	'user.edit',
])

const decide = (allowed: boolean): PolicyDecision => (allowed ? 'allow' : 'abstain')

/**
 * The core's policy: maps each core action to the nodes it needs, with authorship and locks.
 * Anything happening in a category needs `category.view` there. Other actions are nodes a plugin
 * registered and are allowed when held; the core only asks about registered ones.
 */
export const corePermissionPolicy: PermissionPolicy = ({ principal, action, resource, has }) => {
	if (ACCOUNT_ACTIONS.has(action) && !isSignedIn(principal)) return 'abstain'
	if (action === 'category.manage' || action === 'roles.manage') return decide(has(action))
	if (action === 'user.edit') {
		const self = principal.userId !== null && resource.userId === principal.userId
		return decide(has('user.edit.any') || (self && has('user.edit.own')))
	}
	// Nothing happens in a category the principal may not see.
	if (resource.categoryId !== undefined && !has('category.view')) return 'abstain'

	switch (action) {
		case 'category.view':
		case 'thread.view':
			return decide(has('category.view'))
		case 'thread.moderate':
		case 'thread.create':
		case 'post.react':
			return decide(has(action))
		case 'post.create':
			if (!has('post.create')) return 'abstain'
			if (!resource.locked) return 'allow'
			return has('thread.moderate') ? 'allow' : 'deny'
		case 'thread.edit':
		case 'post.edit':
		case 'thread.delete':
		case 'post.delete': {
			if (has(`${action}.any`)) return 'allow'
			const isAuthor = principal.userId !== null && resource.authorId === principal.userId
			if (!isAuthor || !has(`${action}.own`)) return 'abstain'
			return resource.locked ? 'deny' : 'allow'
		}
		default:
			return isForumAction(action) ? 'abstain' : decide(has(action))
	}
}
