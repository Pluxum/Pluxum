// Roles, grants and the permission nodes plugins declare. The store keeps every role and its
// grants in memory as a compiled model (it is small and bounded), so permission checks never
// wait on the database; each change rewrites the rows and recompiles.
import { randomUUID } from 'node:crypto'
import {
	BUILT_IN_PARENTS,
	BUILT_IN_ROLES,
	BUILT_IN_WEIGHTS,
	compileModel,
	errorDetail,
	expandRoles,
	failure,
	failureOf,
	isBuiltInRole,
	isEntityId,
	isImpliedRole,
	isPermissionNode,
	isPermissionPattern,
	isRoleId,
	isSignedIn,
	LOCALE_KEY_RE,
	pruneLocalizedMap,
	pruneLocalizedStrings,
	resolvePermission,
	ROLE_WEIGHT_MAX,
	ROLE_WEIGHT_MIN,
	sanitizeLocalizedStrings,
	slugify,
	topWeight,
	type BuiltInRole,
	type ErrorDetail,
	type ForumError,
	type ForumErrorCode,
	type LocalizedStrings,
	type PermissionGrant,
	type PermissionModel,
	type PermissionNodeDef,
	type PermissionResolution,
	type Principal,
	type RoleDef,
	type RoleDto,
	type AdminViewerDto,
	type RoleId,
	type RoleI18n,
	type ScopedRole,
	type UserRoleDto,
} from '@pluxum/domain'
import { Result } from 'better-result'
import type { PluginDatabase } from '@pluxum/sdk'
import {
	and,
	asc,
	count,
	countDistinct,
	desc,
	eq,
	gt,
	inArray,
	isNotNull,
	isNull,
	or,
	sql,
} from 'drizzle-orm'
import {
	categories,
	type CoreTables,
	roleGrants,
	roles,
	userGrants,
	userRoles,
	users,
} from './database.ts'
import type { PermissionContribution } from '@pluxum/sdk'
import { CONTRIBUTION_ID } from './policies.ts'

type Outcome<T> = Result<T, ForumError>

const ADMIN_PROTECTED_NODES = new Set([
	'*',
	'admin.access',
	'admin.*',
	'roles.manage',
	'roles.*',
	'category.view',
	'category.*',
])

/** What an admin must keep whatever is denied below them: without these nothing can be undone. */
const ADMIN_LIFELINE = ['admin.access', 'roles.manage'] as const

type Transaction = Parameters<Parameters<PluginDatabase<CoreTables>['transaction']>[0]>[0]

const fail = (code: ForumErrorCode, detail: ErrorDetail): Outcome<never> =>
	Result.err(failureOf(code, detail))
const invalid = (detail: ErrorDetail) => fail('invalid', detail)
const forbidden = (detail: ErrorDetail) => fail('forbidden', detail)
const notFound = (entity: 'user' | 'category') =>
	Result.err(failure('not_found', 'entity.not_found', { entity }))

// ── Node registry ────────────────────────────────────────────────────────────────────────────

export type PermissionGroup = Readonly<{
	id: string
	label: string
	labelI18n?: LocalizedStrings
	nodes: PermissionNodeDef[]
}>

/**
 * Open registry of permission nodes. Registration is scoped to the contributor's generation: the
 * returned disposer withdraws exactly that registration. A node belongs to one contribution.
 */
export class PermissionNodeRegistry {
	private readonly groups = new Map<string, PermissionGroup>()
	private readonly owners = new Map<string, string>()

	constructor(private readonly changed: () => void) {}

	register(contribution: PermissionContribution): () => void {
		const { id, label, labelI18n, nodes } = contribution
		if (typeof id !== 'string' || !CONTRIBUTION_ID.test(id)) {
			throw new TypeError(`Invalid permission contribution ID: ${id}`)
		}
		if (this.groups.has(id)) throw new Error(`Permissions "${id}" are already registered`)
		const cleanLabelI18n =
			labelI18n === undefined
				? undefined
				: pruneLocalizedStrings(sanitizeLocalizedStrings(labelI18n, 64) ?? undefined)
		const defs: PermissionNodeDef[] = []
		for (const input of nodes) {
			if (!isPermissionNode(input?.node)) {
				throw new TypeError(`Permissions "${id}" declare an invalid node: ${String(input?.node)}`)
			}
			const owner = this.owners.get(input.node) ?? defs.find((def) => def.node === input.node)
			if (owner) throw new Error(`Permission node "${input.node}" is already registered`)
			const fallback = input.default ?? null
			if (fallback !== null && !isBuiltInRole(fallback)) {
				throw new TypeError(
					`Permission node "${input.node}" names an unknown default: ${String(fallback)}`,
				)
			}
			const nodeLabelI18n =
				input.labelI18n === undefined
					? undefined
					: pruneLocalizedStrings(sanitizeLocalizedStrings(input.labelI18n, 64) ?? undefined)
			const nodeDescI18n =
				input.descriptionI18n === undefined
					? undefined
					: pruneLocalizedStrings(sanitizeLocalizedStrings(input.descriptionI18n, 200) ?? undefined)
			defs.push({
				node: input.node,
				label: input.label,
				...(nodeLabelI18n === undefined ? {} : { labelI18n: nodeLabelI18n }),
				...(input.description === undefined ? {} : { description: input.description }),
				...(nodeDescI18n === undefined ? {} : { descriptionI18n: nodeDescI18n }),
				default: fallback,
				contextual: input.contextual === true,
				...(input.guestAllowed === true ? { guestAllowed: true } : {}),
			})
		}
		const group: PermissionGroup = {
			id,
			label,
			...(cleanLabelI18n === undefined ? {} : { labelI18n: cleanLabelI18n }),
			nodes: defs,
		}
		this.groups.set(id, group)
		for (const def of defs) this.owners.set(def.node, id)
		this.changed()
		return () => {
			// A later registration under the same ID belongs to someone else; leave it alone.
			if (this.groups.get(id) !== group) return
			this.groups.delete(id)
			for (const def of defs) this.owners.delete(def.node)
			this.changed()
		}
	}

	has(node: string): boolean {
		return this.owners.has(node)
	}

	list(): PermissionGroup[] {
		return [...this.groups.values()]
	}

	nodes(): PermissionNodeDef[] {
		return this.list().flatMap((group) => group.nodes)
	}
}

// ── Store ────────────────────────────────────────────────────────────────────────────────────

/** A role with everything the admin pages edit. */
export type RoleDetail = RoleDto &
	Readonly<{
		description: string
		parents: RoleId[]
		builtIn: boolean
		grants: PermissionGrant[]
	}>

export type RoleInput = Readonly<{
	/** Optional: derived from `name` (or generated) when absent or blank. */
	id?: string
	name: string
	/** Optional: defaults to 100 (member tier). */
	weight?: number
	description?: string
	i18n?: RoleI18n
	parents?: readonly string[]
	color?: string | null
	badge?: boolean
}>

export type RolePatch = Partial<Omit<RoleInput, 'id'>>

/** A grant to set: `value` null removes it. */
export type GrantChange = Readonly<{
	node: string
	categoryId: string | null
	value: boolean | null
	/** Account grants only: ISO time it lapses, or null for never. */
	expiresAt?: string | null
}>

export type GrantBatchItem = Readonly<{
	roleId: string
	change: GrantChange
}>

export type UserPermissionsDto = Readonly<{
	roles: UserRoleDto[]
	grants: PermissionGrant[]
}>

export type RoleMemberDto = Readonly<{
	userId: string
	handle: string
	displayName: string
	number: number
	categoryId: string | null
	expiresAt: string | null
}>

export type CategoryMemberDto = RoleMemberDto & Readonly<{ roleId: string }>

const NAME_MAX = 32
const DESCRIPTION_MAX = 200
const COLOR = /^#[0-9a-f]{6}$/
const BUILT_IN_NAMES: Readonly<Record<BuiltInRole, string>> = {
	guest: '游客',
	member: '成员',
	moderator: '版主',
	admin: '管理员',
}

type RoleRow = typeof roles.$inferSelect

/** What the acting principal may do to roles. */
type Authority = Readonly<{ admin: boolean; weight: number }>

export class RoleStore {
	private rows: RoleRow[] = []
	private grants = new Map<RoleId, PermissionGrant[]>()
	private compiled: PermissionModel

	constructor(
		private readonly db: PluginDatabase<CoreTables>,
		private readonly nodes: PermissionNodeRegistry,
		/** The policy chain, so a ban or another policy can still refuse `roles.manage`. */
		private readonly can: (principal: Principal, action: string) => boolean,
	) {
		this.compiled = compileModel([], [])
	}

	get model(): PermissionModel {
		return this.compiled
	}

	/** Re-reads every role and grant; reads run one after another, so the last one wins. */
	load(): Promise<void> {
		const next = this.loading.then(() => this.read())
		// A failed read leaves the model as it was; the next load starts afresh.
		this.loading = next.catch(() => {})
		return next
	}

	private loading: Promise<void> = Promise.resolve()

	private async read(): Promise<void> {
		const roleRows = await this.db.select().from(roles)
		// The migration writes the built-in roles; grants and assignments refer to their rows, so one
		// removed by hand comes back here.
		const missing = BUILT_IN_ROLES.filter((id) => !roleRows.some((row) => row.id === id))
		if (missing.length > 0) {
			roleRows.push(
				...(await this.db.transaction((tx) =>
					tx
						.insert(roles)
						.values(
							missing.map((id) => ({
								id,
								name: BUILT_IN_NAMES[id],
								weight: BUILT_IN_WEIGHTS[id],
								parents: [...BUILT_IN_PARENTS[id]],
							})),
						)
						.onConflictDoNothing()
						.returning(),
				)),
			)
		}
		const grantRows = await this.db.select().from(roleGrants)
		this.rows = roleRows
		const byRole = new Map<RoleId, PermissionGrant[]>()
		for (const row of grantRows) {
			const list = byRole.get(row.roleId) ?? []
			list.push({ node: row.node, value: row.value, categoryId: row.categoryId })
			byRole.set(row.roleId, list)
		}
		this.grants = byRole
		this.recompile()
	}

	/** Rebuilds the model from the rows held and the nodes registered now. */
	recompile(): void {
		this.compiled = this.modelWith(this.grants)
	}

	/** The model as it is, or would be, with these role grants. */
	private modelWith(grants: ReadonlyMap<RoleId, readonly PermissionGrant[]>): PermissionModel {
		const defs: RoleDef[] = this.rows.map((row) => ({
			id: row.id,
			weight: row.weight,
			parents: row.parents,
			grants: grants.get(row.id) ?? [],
		}))
		return compileModel(defs, this.nodes.nodes())
	}

	/** Whether a change takes from an admin what they need to undo it. */
	private locksOut(
		admin: Principal,
		after: Readonly<{ model?: PermissionModel; admin?: Principal }>,
	): boolean {
		return ADMIN_LIFELINE.some(
			(node) =>
				resolvePermission(this.compiled, admin, node).value &&
				!resolvePermission(after.model ?? this.compiled, after.admin ?? admin, node).value,
		)
	}

	resolve(
		principal: Principal,
		node: string,
		categoryId: string | null = null,
		trace = false,
	): PermissionResolution {
		return resolvePermission(this.compiled, principal, node, { categoryId, trace })
	}

	/** Every role, strongest first, as everyone may see it. */
	list(): RoleDto[] {
		return this.details().map(({ id, name, i18n, weight, color, badge }) => ({
			id,
			name,
			...(i18n === undefined ? {} : { i18n }),
			weight,
			color,
			badge,
		}))
	}

	/** Every role with its grants and inheritance, strongest first. */
	details(): RoleDetail[] {
		const stored = new Map(this.rows.map((row) => [row.id, row]))
		return [...this.compiled.roles.values()]
			.toSorted((a, b) => b.weight - a.weight || (a.id < b.id ? -1 : 1))
			.map((role) => {
				const row = stored.get(role.id)
				const i18n = pruneLocalizedMap(row?.i18n)
				return {
					id: role.id,
					name: row?.name ?? role.id,
					...(i18n === undefined ? {} : { i18n }),
					weight: role.weight,
					color: row?.color ?? null,
					badge: row?.badge ?? false,
					description: row?.description ?? '',
					parents: [...role.parents],
					builtIn: isBuiltInRole(role.id),
					grants: [...role.grants],
				}
			})
	}

	/**
	 * Who an account acts as: `member` and its unexpired global/scoped roles and direct grants.
	 * Null when there is no such account.
	 */
	async principalOf(userId: string): Promise<Principal | null> {
		const now = new Date()
		const rows = await this.db
			.select({ role: userRoles.role, categoryId: userRoles.categoryId })
			.from(users)
			.leftJoin(
				userRoles,
				and(
					eq(userRoles.userId, users.id),
					or(isNull(userRoles.expiresAt), gt(userRoles.expiresAt, now)),
				),
			)
			.where(eq(users.id, userId))
		if (rows.length === 0) return null
		const grantRows = await this.db
			.select()
			.from(userGrants)
			.where(
				and(
					eq(userGrants.userId, userId),
					or(isNull(userGrants.expiresAt), gt(userGrants.expiresAt, now)),
				),
			)
		const globalRoles: RoleId[] = []
		const scopedRoles: ScopedRole[] = []
		for (const row of rows) {
			if (row.role === null) continue
			if (row.categoryId === null) globalRoles.push(row.role)
			else if (this.compiled.roles.has(row.role)) {
				scopedRoles.push({ roleId: row.role, categoryId: row.categoryId })
			}
		}
		const held = this.ordered(['member', ...globalRoles])
		const grants = grantRows.map(toGrant)
		return {
			userId,
			roles: held,
			...(scopedRoles.length > 0 ? { scopedRoles } : {}),
			...(grants.length > 0 ? { grants } : {}),
		}
	}

	/** Unexpired global assigned roles of many accounts, weakest first. */
	async rolesOf(userIds: readonly string[]): Promise<Map<string, RoleId[]>> {
		const result = new Map<string, RoleId[]>()
		if (userIds.length === 0) return result
		const now = new Date()
		const rows = await this.db
			.select({ userId: userRoles.userId, role: userRoles.role })
			.from(userRoles)
			.where(
				and(
					inArray(userRoles.userId, [...userIds]),
					isNull(userRoles.categoryId),
					or(isNull(userRoles.expiresAt), gt(userRoles.expiresAt, now)),
				),
			)
		for (const { userId, role } of rows) result.set(userId, [...(result.get(userId) ?? []), role])
		for (const [userId, list] of result) result.set(userId, this.ordered(list))
		return result
	}

	/** Unexpired category-scoped assigned roles of many accounts. */
	async scopedRolesOf(userIds: readonly string[]): Promise<Map<string, ScopedRole[]>> {
		const result = new Map<string, ScopedRole[]>()
		if (userIds.length === 0) return result
		const now = new Date()
		const rows = await this.db
			.select({
				userId: userRoles.userId,
				role: userRoles.role,
				categoryId: userRoles.categoryId,
			})
			.from(userRoles)
			.where(
				and(
					inArray(userRoles.userId, [...userIds]),
					isNotNull(userRoles.categoryId),
					or(isNull(userRoles.expiresAt), gt(userRoles.expiresAt, now)),
				),
			)
		for (const { userId, role, categoryId } of rows) {
			if (categoryId === null) continue
			result.set(userId, [...(result.get(userId) ?? []), { roleId: role, categoryId }])
		}
		return result
	}

	/** Distinct unexpired holders per role (global or scoped). */
	async memberCounts(): Promise<Map<RoleId, number>> {
		const now = new Date()
		const rows = await this.db
			.select({ role: userRoles.role, value: countDistinct(userRoles.userId) })
			.from(userRoles)
			.where(or(isNull(userRoles.expiresAt), gt(userRoles.expiresAt, now)))
			.groupBy(userRoles.role)
		return new Map(rows.map((row) => [row.role, row.value]))
	}

	/** Unexpired scoped role assignments per category. */
	async categoryScopedMemberCounts(): Promise<Map<string, number>> {
		const now = new Date()
		const rows = await this.db
			.select({ categoryId: userRoles.categoryId, value: count() })
			.from(userRoles)
			.where(
				and(
					isNotNull(userRoles.categoryId),
					or(isNull(userRoles.expiresAt), gt(userRoles.expiresAt, now)),
				),
			)
			.groupBy(userRoles.categoryId)
		const out = new Map<string, number>()
		for (const row of rows) {
			if (row.categoryId !== null) out.set(row.categoryId, row.value)
		}
		return out
	}

	/** Known roles among `ids`, weakest first, without repeats. */
	ordered(ids: readonly RoleId[]): RoleId[] {
		const known = [...new Set(ids)].flatMap((id) => {
			const role = this.compiled.roles.get(id)
			return role ? [role] : []
		})
		return known
			.toSorted((a, b) => a.weight - b.weight || (a.id < b.id ? -1 : 1))
			.map((role) => role.id)
	}

	// ── Management (acting principal checked) ──────────────────────────────────────────────

	private authority(actor: Principal): Outcome<Authority> {
		if (!this.can(actor, 'roles.manage')) {
			return isSignedIn(actor)
				? forbidden(errorDetail('permission.denied'))
				: fail('unauthenticated', errorDetail('auth.required'))
		}
		const admin = expandRoles(this.compiled, actor.roles).some((role) => role.id === 'admin')
		return Result.ok({ admin, weight: topWeight(this.compiled, actor) })
	}

	private below(authority: Authority, weight: number): boolean {
		return authority.admin || weight < authority.weight
	}

	/** Whether a role and everything it inherits stay below the actor. */
	private mayEdit(authority: Authority, role: Readonly<{ id: string; weight: number }>): boolean {
		return (
			this.below(authority, role.weight) && this.below(authority, this.maxClosureWeight(role.id))
		)
	}

	private maxClosureWeight(roleId: string): number {
		return (
			(this.compiled.closure.get(roleId) ?? [])[0]?.weight ??
			this.compiled.roles.get(roleId)?.weight ??
			0
		)
	}

	canManageTarget(actor: Principal, target: Principal): boolean {
		const auth = this.authority(actor)
		if (auth.isErr()) return false
		return this.below(auth.value, topWeight(this.compiled, target))
	}

	/** Whether the actor may change `node` in `categoryId` to `value`. */
	private mayGrant(
		authority: Authority,
		actor: Principal,
		node: string,
		categoryId: string | null,
		value: boolean | null,
		existingValue?: boolean,
	): boolean {
		if (authority.admin) return true
		if (value === false) return true
		if (value === true) return isPermissionNode(node) && this.resolve(actor, node, categoryId).value
		return (
			(isPermissionNode(node) && this.resolve(actor, node, categoryId).value) ||
			existingValue === true ||
			existingValue === undefined
		)
	}

	/**
	 * Whether the actor holds everything a role gives, so that handing it out (or inheriting from it)
	 * gives nobody more than the actor has. Asked node by node, defaults and inheritance included.
	 */
	private holdsAllOf(authority: Authority, actor: Principal, roleId: RoleId): boolean {
		if (authority.admin) return true
		const holder: Principal = { userId: '__preview__', roles: ['member', roleId] }
		const contexts = new Set<string | null>([null])
		for (const role of this.compiled.closure.get(roleId) ?? []) {
			for (const grant of role.grants) contexts.add(grant.categoryId)
		}
		const nodes = [...this.compiled.nodes.values()]
		return [...contexts].every((categoryId) =>
			nodes.every(
				(def) =>
					(categoryId !== null && !def.contextual) ||
					!this.resolve(holder, def.node, categoryId).value ||
					this.resolve(actor, def.node, categoryId).value,
			),
		)
	}

	/** Roles the actor may give or take, strongest first. */
	assignableFor(actor: Principal): RoleDto[] {
		const authority = this.authority(actor)
		if (authority.isErr()) return []
		return this.list().filter(
			(role) =>
				!isImpliedRole(role.id) &&
				this.mayEdit(authority.value, role) &&
				this.holdsAllOf(authority.value, actor, role.id),
		)
	}

	/** What the actor may change on the roles pages, by the rules the changes themselves check. */
	reachOf(actor: Principal, categoryIds: readonly string[]): AdminViewerDto {
		const authority = this.authority(actor)
		if (authority.isErr()) {
			return { admin: false, editable: [], assignable: [], maxWeight: 0, held: {} }
		}
		const { admin, weight } = authority.value
		const held: Record<string, string[]> = {}
		if (!admin) {
			const nodes = [...this.compiled.nodes.values()]
			for (const categoryId of [null, ...categoryIds]) {
				held[categoryId ?? ''] = nodes
					.filter(
						(def) =>
							(categoryId === null || def.contextual) &&
							this.resolve(actor, def.node, categoryId).value,
					)
					.map((def) => def.node)
			}
		}
		return {
			admin,
			editable: [...this.compiled.roles.values()]
				.filter((role) => this.mayEdit(authority.value, role))
				.map((role) => role.id),
			assignable: this.assignableFor(actor).map((role) => role.id),
			maxWeight: admin ? ROLE_WEIGHT_MAX : Math.min(ROLE_WEIGHT_MAX, weight - 1),
			held,
		}
	}

	async roleMembers(actor: Principal, roleId: string): Promise<Outcome<RoleMemberDto[]>> {
		const authority = this.authority(actor)
		if (authority.isErr()) return authority
		if (!this.compiled.roles.has(roleId)) return invalid(errorDetail('role.unknown'))
		const now = new Date()
		const rows = await this.db
			.select({
				userId: users.id,
				handle: users.handle,
				displayName: users.displayName,
				number: users.number,
				categoryId: userRoles.categoryId,
				expiresAt: userRoles.expiresAt,
			})
			.from(userRoles)
			.innerJoin(users, eq(users.id, userRoles.userId))
			.where(
				and(
					eq(userRoles.role, roleId),
					or(isNull(userRoles.expiresAt), gt(userRoles.expiresAt, now)),
				),
			)
			.orderBy(desc(users.number))
		return Result.ok(
			rows
				.map((row) => ({
					userId: row.userId,
					handle: row.handle,
					displayName: row.displayName,
					number: row.number,
					categoryId: row.categoryId,
					expiresAt: row.expiresAt?.toISOString() ?? null,
				}))
				.toSorted((a, b) => {
					if (a.categoryId === null && b.categoryId !== null) return -1
					if (a.categoryId !== null && b.categoryId === null) return 1
					return b.number - a.number
				}),
		)
	}

	async categoryMembers(
		actor: Principal,
		categoryId: string,
	): Promise<Outcome<CategoryMemberDto[]>> {
		const authority = this.authority(actor)
		if (authority.isErr()) return authority
		if (!isEntityId(categoryId)) return notFound('category')
		const now = new Date()
		const rows = await this.db
			.select({
				userId: users.id,
				handle: users.handle,
				displayName: users.displayName,
				number: users.number,
				roleId: userRoles.role,
				categoryId: userRoles.categoryId,
				expiresAt: userRoles.expiresAt,
			})
			.from(userRoles)
			.innerJoin(users, eq(users.id, userRoles.userId))
			.where(
				and(
					eq(userRoles.categoryId, categoryId),
					or(isNull(userRoles.expiresAt), gt(userRoles.expiresAt, now)),
				),
			)
			.orderBy(desc(users.number))
		return Result.ok(
			rows.map((row) => ({
				userId: row.userId,
				handle: row.handle,
				displayName: row.displayName,
				number: row.number,
				roleId: row.roleId,
				categoryId: row.categoryId,
				expiresAt: row.expiresAt?.toISOString() ?? null,
			})),
		)
	}

	async createRole(actor: Principal, input: RoleInput): Promise<Outcome<RoleDetail>> {
		const authority = this.authority(actor)
		if (authority.isErr()) return authority
		const fields = this.fields(input, null)
		if (fields.isErr()) return fields
		const rawId = input.id?.trim() ?? ''
		let roleId: string
		if (rawId === '') {
			roleId = this.deriveRoleId(fields.value.name ?? '')
		} else {
			if (!isRoleId(rawId) || isBuiltInRole(rawId)) return invalid(errorDetail('role.id_invalid'))
			if (this.compiled.roles.has(rawId)) return fail('conflict', errorDetail('role.id_taken'))
			roleId = rawId
		}
		const weight = fields.value.weight ?? 100
		const parents = fields.value.parents ?? []
		if (!this.below(authority.value, weight)) return forbidden(errorDetail('role.outranked'))
		const parentError = this.parentsInvalid(authority.value, actor, roleId, parents, weight)
		if (parentError) return parentError
		const inserted = await this.db.transaction(async (tx) => {
			const [existing] = await tx.select({ id: roles.id }).from(roles).where(eq(roles.id, roleId))
			if (existing) return false
			await tx
				.insert(roles)
				.values({
					id: roleId,
					name: fields.value.name ?? roleId,
					description: fields.value.description ?? '',
					i18n: fields.value.i18n ?? {},
					weight,
					parents: [...parents],
					color: fields.value.color ?? null,
					badge: fields.value.badge ?? false,
				})
				.onConflictDoNothing()
			return true
		})
		if (!inserted) return fail('conflict', errorDetail('role.id_taken'))
		await this.load()
		return this.detail(roleId)
	}

	async updateRole(
		actor: Principal,
		roleId: string,
		patch: RolePatch,
	): Promise<Outcome<RoleDetail>> {
		const authority = this.authority(actor)
		if (authority.isErr()) return authority
		const current = this.compiled.roles.get(roleId)
		if (!current) return invalid(errorDetail('role.unknown'))
		if (!this.mayEdit(authority.value, current)) {
			return forbidden(errorDetail('role.outranked'))
		}
		const fields = this.fields(patch, roleId)
		if (fields.isErr()) return fields
		const { weight, parents, ...rest } = fields.value
		if (isBuiltInRole(roleId) && (weight !== undefined || parents !== undefined)) {
			return invalid(errorDetail('role.built_in'))
		}
		const effectiveWeight = weight ?? current.weight
		if (weight !== undefined && !this.below(authority.value, weight)) {
			return forbidden(errorDetail('role.outranked'))
		}
		const effectiveParents = parents ?? current.parents
		if (parents !== undefined || weight !== undefined) {
			const parentError = this.parentsInvalid(
				authority.value,
				actor,
				roleId,
				effectiveParents,
				effectiveWeight,
			)
			if (parentError) return parentError
		}
		if (weight !== undefined) {
			for (const other of this.compiled.roles.values()) {
				if (
					other.id !== roleId &&
					other.parents.includes(roleId) &&
					other.weight < effectiveWeight
				) {
					return invalid(errorDetail('role.parent_invalid'))
				}
			}
		}
		const change: Partial<typeof roles.$inferInsert> = {
			...rest,
			...(weight === undefined ? {} : { weight }),
			...(parents === undefined ? {} : { parents: [...parents] }),
		}
		if (Object.keys(change).length === 0) return this.detail(roleId)
		await this.db.transaction((tx) => tx.update(roles).set(change).where(eq(roles.id, roleId)))
		await this.load()
		return this.detail(roleId)
	}

	async deleteRole(actor: Principal, roleId: string): Promise<Outcome<void>> {
		const authority = this.authority(actor)
		if (authority.isErr()) return authority
		const current = this.compiled.roles.get(roleId)
		if (!current) return invalid(errorDetail('role.unknown'))
		if (isBuiltInRole(roleId)) return invalid(errorDetail('role.built_in'))
		if (!this.mayEdit(authority.value, current)) {
			return forbidden(errorDetail('role.outranked'))
		}
		await this.db.transaction(async (tx) => {
			// Roles that inherited from it inherit from what it inherited instead.
			const heirs = (await tx.select().from(roles)).filter((row) => row.parents.includes(roleId))
			// Sequential: a transaction's connection runs one query at a time (pg 9 refuses overlap).
			for (const row of heirs) {
				const parents = [
					...new Set(row.parents.flatMap((id) => (id === roleId ? current.parents : [id]))),
				]
				// oxlint-disable-next-line no-await-in-loop -- one query at a time on the transaction client.
				await tx.update(roles).set({ parents }).where(eq(roles.id, row.id))
			}
			await tx.delete(roles).where(eq(roles.id, roleId))
		})
		await this.load()
		return Result.ok(undefined)
	}

	async setRoleGrant(
		actor: Principal,
		roleId: string,
		change: GrantChange,
	): Promise<Outcome<RoleDetail>> {
		const res = await this.setRoleGrantsBatch(actor, [{ roleId, change }])
		if (res.isErr()) return res
		return this.detail(roleId)
	}

	async setRoleGrantsBatch(
		actor: Principal,
		items: readonly GrantBatchItem[],
	): Promise<Outcome<void>> {
		const authority = this.authority(actor)
		if (authority.isErr()) return authority
		if (items.length === 0) return Result.ok(undefined)

		const validated: Array<{
			role: RoleDef
			node: string
			categoryId: string | null
			value: boolean | null
		}> = []
		const categoryCheckIds = new Set<string>()
		for (const { roleId, change } of items) {
			const { node, value, categoryId } = change
			// Names the refused change, so a page that saves many at once can point at it.
			const at = (detail: ErrorDetail): ErrorDetail => ({
				...detail,
				params: { roleId, node, ...(categoryId === null ? {} : { categoryId }) },
			})
			const role = this.compiled.roles.get(roleId)
			if (!role) return invalid(at(errorDetail('role.unknown')))
			if (!this.mayEdit(authority.value, role)) {
				return forbidden(at(errorDetail('role.outranked')))
			}
			if (!isPermissionPattern(node)) return invalid(at(errorDetail('permission.node_invalid')))
			if (role.id === 'admin' && value === false && ADMIN_PROTECTED_NODES.has(node)) {
				return invalid(at(errorDetail('role.built_in')))
			}
			if (categoryId !== null) {
				if (!isEntityId(categoryId)) return notFound('category')
				const def = this.compiled.nodes.get(node)
				if (def && !def.contextual) return invalid(at(errorDetail('permission.node_invalid')))
				categoryCheckIds.add(categoryId)
			}
			const existing = this.compiled.index.get(role.id)?.get(`${categoryId ?? ''}|${node}`)
			if (!this.mayGrant(authority.value, actor, node, categoryId, value, existing)) {
				return forbidden(at(errorDetail('role.grant_unheld')))
			}
			validated.push({ role, node, categoryId, value })
		}

		if (categoryCheckIds.size > 0) {
			const wanted = [...categoryCheckIds]
			const found = await this.db
				.select({ id: categories.id })
				.from(categories)
				.where(inArray(categories.id, wanted))
			if (found.length !== wanted.length) return notFound('category')
		}

		const deduped = new Map<string, (typeof validated)[number]>()
		for (const entry of validated) {
			deduped.set(`${entry.role.id}|${entry.categoryId ?? ''}|${entry.node}`, entry)
		}
		// Denials reach admins through the roles they inherit from, `member` and wildcards included.
		const after = new Map<RoleId, PermissionGrant[]>(this.grants)
		for (const { role, node, categoryId, value } of deduped.values()) {
			const others = (after.get(role.id) ?? []).filter(
				(grant) => grant.node !== node || grant.categoryId !== categoryId,
			)
			after.set(role.id, value === null ? others : [...others, { node, categoryId, value }])
		}
		const admin: Principal = { userId: '__preview__', roles: ['member', 'admin'] }
		if (this.locksOut(admin, { model: this.modelWith(after) })) {
			return invalid(errorDetail('role.admin_lockout'))
		}

		const toDelete: Array<(typeof validated)[number]> = []
		const toUpsert: Array<(typeof validated)[number] & { value: boolean }> = []
		for (const entry of deduped.values()) {
			if (entry.value === null) toDelete.push(entry)
			else toUpsert.push({ ...entry, value: entry.value })
		}

		await this.db.transaction(async (tx) => {
			if (toDelete.length > 0) {
				await tx
					.delete(roleGrants)
					.where(
						or(
							...toDelete.map((entry) =>
								and(
									eq(roleGrants.roleId, entry.role.id),
									eq(roleGrants.node, entry.node),
									entry.categoryId === null
										? isNull(roleGrants.categoryId)
										: eq(roleGrants.categoryId, entry.categoryId),
								),
							),
						),
					)
			}
			if (toUpsert.length > 0) {
				await tx
					.insert(roleGrants)
					.values(
						toUpsert.map((entry) => ({
							roleId: entry.role.id,
							node: entry.node,
							categoryId: entry.categoryId,
							value: entry.value,
						})),
					)
					.onConflictDoUpdate({
						target: [roleGrants.roleId, roleGrants.node, roleGrants.categoryId],
						set: { value: sql`excluded.value` },
					})
			}
		})
		await this.load()
		return Result.ok(undefined)
	}

	/** An account's assigned roles and own grants, unexpired. */
	async userPermissions(actor: Principal, userId: string): Promise<Outcome<UserPermissionsDto>> {
		const authority = this.authority(actor)
		if (authority.isErr()) return authority
		if (!isEntityId(userId)) return notFound('user')
		const now = new Date()
		const [user] = await this.db.select({ id: users.id }).from(users).where(eq(users.id, userId))
		if (!user) return notFound('user')
		const roleRows = await this.db
			.select()
			.from(userRoles)
			.where(
				and(
					eq(userRoles.userId, userId),
					or(isNull(userRoles.expiresAt), gt(userRoles.expiresAt, now)),
				),
			)
		const grantRows = await this.db
			.select()
			.from(userGrants)
			.where(
				and(
					eq(userGrants.userId, userId),
					or(isNull(userGrants.expiresAt), gt(userGrants.expiresAt, now)),
				),
			)
			.orderBy(asc(userGrants.node))
		const read = { roleRows, grantRows }
		const weightOf = (roleId: string) => this.compiled.roles.get(roleId)?.weight ?? 0
		const sortedRoles = read.roleRows
			.map((row) => ({
				roleId: row.role,
				categoryId: row.categoryId,
				expiresAt: row.expiresAt?.toISOString() ?? null,
			}))
			.toSorted((a, b) => {
				if (a.categoryId === null && b.categoryId !== null) return -1
				if (a.categoryId !== null && b.categoryId === null) return 1
				if (a.categoryId !== b.categoryId)
					return (a.categoryId ?? '') < (b.categoryId ?? '') ? -1 : 1
				const diff = weightOf(a.roleId) - weightOf(b.roleId)
				return diff !== 0 ? diff : a.roleId < b.roleId ? -1 : 1
			})
		return Result.ok({
			roles: sortedRoles,
			grants: read.grantRows.map(toGrant),
		})
	}

	async assignRole(
		actor: Principal,
		userId: string,
		roleId: string,
		expiresAt: string | null = null,
		categoryId: string | null = null,
	): Promise<Outcome<void>> {
		const authority = this.authority(actor)
		if (authority.isErr()) return authority
		const checked = await this.mayChangeUser(authority.value, userId, roleId)
		if (checked.isErr()) return checked
		if (!this.holdsAllOf(authority.value, actor, roleId)) {
			return forbidden(errorDetail('role.grant_unheld'))
		}
		const expiry = parseExpiry(expiresAt)
		if (expiry === undefined) return invalid(errorDetail('role.expiry_invalid'))
		return this.assign(userId, roleId, expiry, categoryId)
	}

	async unassignRole(
		actor: Principal,
		userId: string,
		roleId: string,
		categoryId: string | null = null,
	): Promise<Outcome<void>> {
		const authority = this.authority(actor)
		if (authority.isErr()) return authority
		const checked = await this.mayChangeUser(authority.value, userId, roleId)
		if (checked.isErr()) return checked
		return this.unassign(userId, roleId, categoryId)
	}

	async setUserGrant(
		actor: Principal,
		userId: string,
		change: GrantChange,
	): Promise<Outcome<void>> {
		const authority = this.authority(actor)
		if (authority.isErr()) return authority
		if (!isEntityId(userId)) return notFound('user')
		const target = await this.principalOf(userId)
		if (target === null) return notFound('user')
		if (!this.below(authority.value, topWeight(this.compiled, target))) {
			return forbidden(errorDetail('role.outranked'))
		}
		const { node, value, categoryId } = change
		if (!isPermissionPattern(node)) return invalid(errorDetail('permission.node_invalid'))
		if (categoryId !== null) {
			if (!isEntityId(categoryId)) return notFound('category')
			const def = this.compiled.nodes.get(node)
			if (def && !def.contextual) return invalid(errorDetail('permission.node_invalid'))
			const [found] = await this.db
				.select({ id: categories.id })
				.from(categories)
				.where(eq(categories.id, categoryId))
			if (!found) return notFound('category')
		}
		const existingRow = target.grants?.find((g) => g.node === node && g.categoryId === categoryId)
		const expiry = parseExpiry(change.expiresAt)
		if (expiry === undefined) return invalid(errorDetail('role.expiry_invalid'))
		// A denial written over a longer one ends it early, which is taking it away.
		const heldUntil = Date.parse(existingRow?.expiresAt ?? '') || Infinity
		const shortens = existingRow?.value === false && (expiry?.getTime() ?? Infinity) < heldUntil
		const effect = value === false && shortens ? null : value
		if (!this.mayGrant(authority.value, actor, node, categoryId, effect, existingRow?.value)) {
			return forbidden(errorDetail('role.grant_unheld'))
		}
		const kept = (target.grants ?? []).filter((grant) => grant !== existingRow)
		const after = {
			...target,
			grants: value === null ? kept : [...kept, { node, categoryId, value }],
		}
		if (target.roles.includes('admin') && this.locksOut(target, { admin: after })) {
			return invalid(errorDetail('role.admin_lockout'))
		}
		await this.db.transaction(async (tx) => {
			const key = and(
				eq(userGrants.userId, userId),
				eq(userGrants.node, node),
				categoryId === null ? isNull(userGrants.categoryId) : eq(userGrants.categoryId, categoryId),
			)
			if (value === null) {
				await tx.delete(userGrants).where(key)
				return
			}
			await tx
				.insert(userGrants)
				.values({ userId, node, categoryId, value, expiresAt: expiry })
				.onConflictDoUpdate({
					target: [userGrants.userId, userGrants.node, userGrants.categoryId],
					set: { value, expiresAt: expiry },
				})
		})
		return Result.ok(undefined)
	}

	// ── Privileged (callers decide who may) ────────────────────────────────────────────────

	/** Gives an account a role (lasting unless `expiresAt`, global unless `categoryId`); replaces an earlier expiry. */
	async assign(
		userId: string,
		roleId: string,
		expiresAt: Date | null = null,
		categoryId: string | null = null,
	): Promise<Outcome<void>> {
		if (!this.compiled.roles.has(roleId)) return invalid(errorDetail('role.unknown'))
		if (isImpliedRole(roleId)) return invalid(errorDetail('role.implied'))
		if (!isEntityId(userId)) return notFound('user')
		if (categoryId !== null) {
			if (roleId === 'admin') return invalid(errorDetail('role.built_in'))
			if (!isEntityId(categoryId)) return notFound('category')
		}
		return this.db.transaction(async (tx) => {
			const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId))
			if (!user) return notFound('user')
			if (categoryId !== null) {
				const [cat] = await tx
					.select({ id: categories.id })
					.from(categories)
					.where(eq(categories.id, categoryId))
				if (!cat) return notFound('category')
			}
			if (
				roleId === 'admin' &&
				categoryId === null &&
				expiresAt !== null &&
				(await this.isLastAdmin(tx, userId))
			) {
				return invalid(errorDetail('role.last_admin'))
			}
			await tx
				.insert(userRoles)
				.values({ userId, role: roleId, categoryId, expiresAt })
				.onConflictDoUpdate({
					target: [userRoles.userId, userRoles.role, userRoles.categoryId],
					set: { expiresAt },
				})
			return Result.ok(undefined)
		})
	}

	/** Takes a role away; the forum keeps at least one lasting admin. */
	async unassign(
		userId: string,
		roleId: string,
		categoryId: string | null = null,
	): Promise<Outcome<void>> {
		if (!isEntityId(userId)) return notFound('user')
		if (categoryId !== null && !isEntityId(categoryId)) return notFound('category')
		return this.db.transaction(async (tx) => {
			if (roleId === 'admin' && categoryId === null && (await this.isLastAdmin(tx, userId))) {
				return invalid(errorDetail('role.last_admin'))
			}
			await tx
				.delete(userRoles)
				.where(
					and(
						eq(userRoles.userId, userId),
						eq(userRoles.role, roleId),
						categoryId === null
							? isNull(userRoles.categoryId)
							: eq(userRoles.categoryId, categoryId),
					),
				)
			return Result.ok(undefined)
		})
	}

	/**
	 * Whether the account is the only lasting admin. Holds every lasting admin's row until the
	 * transaction ends, so two of them cannot both leave on the strength of the other.
	 */
	async isLastAdmin(tx: Transaction, userId: string): Promise<boolean> {
		const admins = await tx
			.select({ userId: userRoles.userId })
			.from(userRoles)
			.where(
				and(eq(userRoles.role, 'admin'), isNull(userRoles.categoryId), isNull(userRoles.expiresAt)),
			)
			.orderBy(asc(userRoles.id))
			.for('update')
		return admins.length > 0 && admins.every((admin) => admin.userId === userId)
	}

	// ── Checks ─────────────────────────────────────────────────────────────────────────────

	private async detail(roleId: string): Promise<Outcome<RoleDetail>> {
		const found = this.details().find((role) => role.id === roleId)
		return found ? Result.ok(found) : invalid(errorDetail('role.unknown'))
	}

	private deriveRoleId(name: string): string {
		let base = slugify(name).slice(0, 32).replace(/-+$/, '')
		if (!/^[a-z]/.test(base)) base = base ? `r-${base}`.slice(0, 32).replace(/-+$/, '') : ''
		if (base.length < 2) {
			for (;;) {
				const candidate = `r-${randomUUID().slice(0, 8)}`
				if (!this.compiled.roles.has(candidate)) return candidate
			}
		}
		if (!this.compiled.roles.has(base) && !isBuiltInRole(base)) return base
		for (let i = 2; i < 1000; i++) {
			const suffix = `-${i}`
			const candidate = `${base.slice(0, 32 - suffix.length)}${suffix}`
			if (!this.compiled.roles.has(candidate)) return candidate
		}
		return `r-${randomUUID().slice(0, 8)}`
	}

	private weightInvalid() {
		return invalid(
			errorDetail('role.weight_invalid', { min: ROLE_WEIGHT_MIN, max: ROLE_WEIGHT_MAX }),
		)
	}

	/** Checks the given fields; absent ones stay absent. */
	private fields(input: RolePatch, roleId: string | null): Outcome<RolePatch> {
		const out: { -readonly [K in keyof RolePatch]: RolePatch[K] } = {}
		if (input.name !== undefined || roleId === null) {
			const name = input.name?.trim() ?? ''
			if (name.length === 0 || name.length > NAME_MAX)
				return invalid(errorDetail('role.name_invalid'))
			out.name = name
		}
		if (input.description !== undefined) {
			out.description = input.description.trim().slice(0, DESCRIPTION_MAX)
		}
		if (input.i18n !== undefined) {
			if (typeof input.i18n !== 'object' || input.i18n === null || Array.isArray(input.i18n)) {
				return invalid(errorDetail('request.invalid'))
			}
			const entries = Object.entries(input.i18n)
			if (entries.length > 32) return invalid(errorDetail('request.invalid'))
			const cleaned: Record<string, { name?: string; description?: string }> = {}
			for (const [locale, rawFields] of entries) {
				if (
					!LOCALE_KEY_RE.test(locale) ||
					typeof rawFields !== 'object' ||
					rawFields === null ||
					Array.isArray(rawFields)
				) {
					return invalid(errorDetail('request.invalid'))
				}
				const localized: { name?: string; description?: string } = {}
				if (rawFields.name !== undefined) {
					const name = rawFields.name.trim()
					if (name !== '') {
						if (/\p{Cc}/u.test(name) || Array.from(name).length > NAME_MAX) {
							return invalid(errorDetail('role.name_invalid'))
						}
						localized.name = name
					}
				}
				if (rawFields.description !== undefined) {
					const description = rawFields.description.trim()
					if (description !== '') {
						localized.description = Array.from(description).slice(0, DESCRIPTION_MAX).join('')
					}
				}
				if (Object.keys(localized).length > 0) cleaned[locale] = localized
			}
			out.i18n = cleaned
		}
		if (input.weight !== undefined) {
			const weight = input.weight
			if (!Number.isSafeInteger(weight) || weight < ROLE_WEIGHT_MIN || weight > ROLE_WEIGHT_MAX) {
				return this.weightInvalid()
			}
			out.weight = weight
		}
		if (input.parents !== undefined) {
			out.parents = [...new Set(input.parents)]
		}
		if (input.color !== undefined) {
			const color = input.color?.trim().toLowerCase() ?? null
			if (color !== null && !COLOR.test(color)) return invalid(errorDetail('role.color_invalid'))
			out.color = color
		}
		if (input.badge !== undefined) out.badge = input.badge
		return Result.ok(out)
	}

	/** Rejects unknown/implied parents, cycles, inverted weights, and parents above or beyond the actor. */
	private parentsInvalid(
		authority: Authority,
		actor: Principal,
		roleId: string,
		parents: readonly string[],
		targetWeight: number,
	): Outcome<never> | null {
		for (const parentId of parents) {
			if (parentId === roleId || isImpliedRole(parentId)) {
				return invalid(errorDetail('role.parent_invalid'))
			}
			const parent = this.compiled.roles.get(parentId)
			if (!parent) return invalid(errorDetail('role.parent_invalid'))
			if (parent.weight > targetWeight) return invalid(errorDetail('role.parent_invalid'))
			if ((this.compiled.closure.get(parentId) ?? []).some((role) => role.id === roleId)) {
				return invalid(errorDetail('role.parent_invalid'))
			}
			if (!this.below(authority, this.maxClosureWeight(parentId))) {
				return forbidden(errorDetail('role.outranked'))
			}
			// One it already inherits from was somebody else's decision.
			const inherited = this.compiled.roles.get(roleId)?.parents.includes(parentId) === true
			if (!inherited && !this.holdsAllOf(authority, actor, parentId)) {
				return forbidden(errorDetail('role.grant_unheld'))
			}
		}
		return null
	}

	private async mayChangeUser(
		authority: Authority,
		userId: string,
		roleId: string,
	): Promise<Outcome<void>> {
		const role = this.compiled.roles.get(roleId)
		if (!role) return invalid(errorDetail('role.unknown'))
		if (isImpliedRole(roleId)) return invalid(errorDetail('role.implied'))
		if (!isEntityId(userId)) return notFound('user')
		const target = await this.principalOf(userId)
		if (target === null) return notFound('user')
		if (
			!this.mayEdit(authority, role) ||
			!this.below(authority, topWeight(this.compiled, target))
		) {
			return forbidden(errorDetail('role.outranked'))
		}
		return Result.ok(undefined)
	}
}

function toGrant(row: typeof userGrants.$inferSelect): PermissionGrant {
	return {
		node: row.node,
		value: row.value,
		categoryId: row.categoryId,
		expiresAt: row.expiresAt?.toISOString() ?? null,
	}
}

/** A future time, or null for never; undefined when invalid or not in the future. */
function parseExpiry(value: string | null | undefined): Date | null | undefined {
	if (value === null || value === undefined) return null
	const time = Date.parse(value)
	if (!Number.isFinite(time) || time <= Date.now()) return undefined
	return new Date(time)
}
