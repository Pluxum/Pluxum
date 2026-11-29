// Roles, grants and the permission nodes plugins declare. The store keeps every role and its
// grants in memory as a compiled model (it is small and bounded), so permission checks never
// wait on the database; each change rewrites the rows and recompiles.
import {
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
	resolvePermission,
	ROLE_WEIGHT_MAX,
	ROLE_WEIGHT_MIN,
	topWeight,
	type ErrorDetail,
	type ForumError,
	type ForumErrorCode,
	type PermissionDefault,
	type PermissionGrant,
	type PermissionModel,
	type PermissionNodeDef,
	type PermissionResolution,
	type Principal,
	type RoleDef,
	type RoleDto,
	type RoleId,
	type UserRoleDto,
} from '@pluxum/domain'
import { Result } from '@pluxel/core/better-result'
import type { PluginDatabaseHandle } from '@pluxel/services/pg'
import { and, asc, count, eq, gt, inArray, isNull, ne, or } from 'drizzle-orm'
import {
	categories,
	type ForumDatabase,
	roleGrants,
	roles,
	userGrants,
	userRoles,
	users,
} from './database'
import { CONTRIBUTION_ID } from './policies'

type Outcome<T> = Result<T, ForumError>

const fail = (code: ForumErrorCode, detail: ErrorDetail): Outcome<never> =>
	Result.err(failureOf(code, detail))
const invalid = (detail: ErrorDetail) => fail('invalid', detail)
const forbidden = (detail: ErrorDetail) => fail('forbidden', detail)
const notFound = (entity: 'user' | 'category') =>
	Result.err(failure('not_found', 'entity.not_found', { entity }))

// ── Node registry ────────────────────────────────────────────────────────────────────────────

/** One node as a plugin declares it; `default` null (or absent) means nobody holds it unasked. */
export type PermissionNodeInput = Readonly<{
	node: string
	label: string
	description?: string
	default?: PermissionDefault
	/** Whether a category may override it; default false. */
	contextual?: boolean
}>

/** The nodes one plugin declares, under its contribution ID (e.g. `forum-messages`). */
export type PermissionContribution = Readonly<{
	id: string
	/** The plugin's name, heading its nodes on the admin page. */
	label: string
	nodes: readonly PermissionNodeInput[]
}>

export type PermissionGroup = Readonly<{ id: string; label: string; nodes: PermissionNodeDef[] }>

/**
 * Open registry of permission nodes. Registration is scoped to the contributor's generation: the
 * returned disposer withdraws exactly that registration. A node belongs to one contribution.
 */
export class PermissionNodeRegistry {
	private readonly groups = new Map<string, PermissionGroup>()
	private readonly owners = new Map<string, string>()

	constructor(private readonly changed: () => void) {}

	register(contribution: PermissionContribution): () => void {
		const { id, label, nodes } = contribution
		if (typeof id !== 'string' || !CONTRIBUTION_ID.test(id)) {
			throw new TypeError(`Invalid permission contribution ID: ${id}`)
		}
		if (this.groups.has(id)) throw new Error(`Permissions "${id}" are already registered`)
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
			defs.push({
				node: input.node,
				label: input.label,
				...(input.description === undefined ? {} : { description: input.description }),
				default: fallback,
				contextual: input.contextual === true,
			})
		}
		const group: PermissionGroup = { id, label, nodes: defs }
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
	id: string
	name: string
	weight: number
	description?: string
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

export type UserPermissionsDto = Readonly<{
	roles: UserRoleDto[]
	grants: PermissionGrant[]
}>

const NAME_MAX = 32
const DESCRIPTION_MAX = 200
const COLOR = /^#[0-9a-f]{6}$/
const BUILT_IN_NAMES: Readonly<Record<string, string>> = {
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
		private readonly database: PluginDatabaseHandle<typeof ForumDatabase>,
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
		const [roleRows, grantRows] = await this.database.read(async (db) => [
			await db.select().from(roles),
			await db.select().from(roleGrants),
		])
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
		const defs: RoleDef[] = this.rows.map((row) => ({
			id: row.id,
			weight: row.weight,
			parents: row.parents,
			grants: this.grants.get(row.id) ?? [],
		}))
		this.compiled = compileModel(defs, this.nodes.nodes())
	}

	resolve(
		principal: Principal,
		node: string,
		categoryId: string | null = null,
	): PermissionResolution {
		return resolvePermission(this.compiled, principal, node, { categoryId })
	}

	/** Every role, strongest first, as everyone may see it. */
	list(): RoleDto[] {
		return this.details().map(({ id, name, weight, color, badge }) => ({
			id,
			name,
			weight,
			color,
			badge,
		}))
	}

	/** Every role with its grants and inheritance, strongest first. */
	details(): RoleDetail[] {
		const stored = new Map(this.rows.map((row) => [row.id, row]))
		return [...this.compiled.roles.values()]
			.toSorted((a, b) => b.weight - a.weight)
			.map((role) => {
				const row = stored.get(role.id)
				return {
					id: role.id,
					name: row?.name ?? BUILT_IN_NAMES[role.id] ?? role.id,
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
	 * Who an account acts as: `member` and its unexpired roles (weakest first) and grants. Null
	 * when there is no such account.
	 */
	async principalOf(userId: string): Promise<Principal | null> {
		const now = new Date()
		const read = await this.database.read(async (db) => {
			const rows = await db
				.select({ role: userRoles.role })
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
			const grants = await db
				.select()
				.from(userGrants)
				.where(
					and(
						eq(userGrants.userId, userId),
						or(isNull(userGrants.expiresAt), gt(userGrants.expiresAt, now)),
					),
				)
			return { roles: rows.flatMap((row) => (row.role === null ? [] : [row.role])), grants }
		})
		if (read === null) return null
		const held = this.ordered(['member', ...read.roles])
		const grants = read.grants.map(toGrant)
		return grants.length === 0 ? { userId, roles: held } : { userId, roles: held, grants }
	}

	/** Unexpired assigned roles of many accounts, weakest first. */
	async rolesOf(userIds: readonly string[]): Promise<Map<string, RoleId[]>> {
		const result = new Map<string, RoleId[]>()
		if (userIds.length === 0) return result
		const now = new Date()
		const rows = await this.database.read((db) =>
			db
				.select({ userId: userRoles.userId, role: userRoles.role })
				.from(userRoles)
				.where(
					and(
						inArray(userRoles.userId, [...userIds]),
						or(isNull(userRoles.expiresAt), gt(userRoles.expiresAt, now)),
					),
				),
		)
		for (const { userId, role } of rows) result.set(userId, [...(result.get(userId) ?? []), role])
		for (const [userId, list] of result) result.set(userId, this.ordered(list))
		return result
	}

	/** Known roles among `ids`, weakest first, without repeats. */
	ordered(ids: readonly RoleId[]): RoleId[] {
		const known = [...new Set(ids)].flatMap((id) => {
			const role = this.compiled.roles.get(id)
			return role ? [role] : []
		})
		return known.toSorted((a, b) => a.weight - b.weight).map((role) => role.id)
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

	/** Whether the actor may hand out `node` (admins anything; others only nodes they hold). */
	private mayGrant(authority: Authority, actor: Principal, node: string): boolean {
		if (authority.admin) return true
		return isPermissionNode(node) && this.resolve(actor, node).value
	}

	/** Roles the actor may give or take, strongest first. */
	assignableFor(actor: Principal): RoleDto[] {
		const authority = this.authority(actor)
		if (authority.isErr()) return []
		return this.list().filter(
			(role) => !isImpliedRole(role.id) && this.below(authority.value, role.weight),
		)
	}

	async createRole(actor: Principal, input: RoleInput): Promise<Outcome<RoleDetail>> {
		const authority = this.authority(actor)
		if (authority.isErr()) return authority
		if (!isRoleId(input?.id) || isBuiltInRole(input.id))
			return invalid(errorDetail('role.id_invalid'))
		const fields = this.fields(input, null)
		if (fields.isErr()) return fields
		const { weight, parents } = fields.value
		if (weight === undefined) return this.weightInvalid()
		if (!this.below(authority.value, weight)) return forbidden(errorDetail('role.outranked'))
		if (this.compiled.roles.has(input.id)) return fail('conflict', errorDetail('role.id_taken'))
		const cycle = this.parentsInvalid(input.id, parents ?? ['member'])
		if (cycle) return cycle
		const inserted = await this.database.transaction(async (tx) => {
			const [taken] = await tx.select({ id: roles.id }).from(roles).where(eq(roles.weight, weight))
			if (taken) return false
			await tx
				.insert(roles)
				.values({
					id: input.id,
					name: fields.value.name ?? input.id,
					description: fields.value.description ?? '',
					weight,
					parents: [...(parents ?? ['member'])],
					color: fields.value.color ?? null,
					badge: fields.value.badge ?? false,
				})
				.onConflictDoNothing()
			return true
		})
		if (!inserted) return fail('conflict', errorDetail('role.weight_taken'))
		await this.load()
		return this.detail(input.id)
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
		if (!this.below(authority.value, current.weight))
			return forbidden(errorDetail('role.outranked'))
		const fields = this.fields(patch, roleId)
		if (fields.isErr()) return fields
		const { weight, parents, ...rest } = fields.value
		if (isBuiltInRole(roleId) && (weight !== undefined || parents !== undefined)) {
			return invalid(errorDetail('role.built_in'))
		}
		if (weight !== undefined && !this.below(authority.value, weight)) {
			return forbidden(errorDetail('role.outranked'))
		}
		if (parents !== undefined) {
			const cycle = this.parentsInvalid(roleId, parents)
			if (cycle) return cycle
		}
		const change: Partial<typeof roles.$inferInsert> = {
			...rest,
			...(weight === undefined ? {} : { weight }),
			...(parents === undefined ? {} : { parents: [...parents] }),
		}
		const done = await this.database.transaction(async (tx) => {
			if (weight !== undefined) {
				const [taken] = await tx
					.select({ id: roles.id })
					.from(roles)
					.where(and(eq(roles.weight, weight), ne(roles.id, roleId)))
				if (taken) return false
			}
			// A built-in role may have no row yet (a hand-cleaned database): write one.
			await tx
				.insert(roles)
				.values({
					id: roleId,
					name: BUILT_IN_NAMES[roleId] ?? roleId,
					weight: current.weight,
					parents: [...current.parents],
					...change,
				})
				.onConflictDoUpdate({ target: roles.id, set: change })
			return true
		})
		if (!done) return fail('conflict', errorDetail('role.weight_taken'))
		await this.load()
		return this.detail(roleId)
	}

	async deleteRole(actor: Principal, roleId: string): Promise<Outcome<void>> {
		const authority = this.authority(actor)
		if (authority.isErr()) return authority
		const current = this.compiled.roles.get(roleId)
		if (!current) return invalid(errorDetail('role.unknown'))
		if (isBuiltInRole(roleId)) return invalid(errorDetail('role.built_in'))
		if (!this.below(authority.value, current.weight))
			return forbidden(errorDetail('role.outranked'))
		await this.database.transaction(async (tx) => {
			// Roles that inherited from it inherit from what it inherited instead.
			const heirs = (await tx.select().from(roles)).filter((row) => row.parents.includes(roleId))
			await Promise.all(
				heirs.map((row) => {
					const parents = [
						...new Set(row.parents.flatMap((id) => (id === roleId ? current.parents : [id]))),
					]
					return tx.update(roles).set({ parents }).where(eq(roles.id, row.id))
				}),
			)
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
		const authority = this.authority(actor)
		if (authority.isErr()) return authority
		const role = this.compiled.roles.get(roleId)
		if (!role) return invalid(errorDetail('role.unknown'))
		if (!this.below(authority.value, role.weight)) return forbidden(errorDetail('role.outranked'))
		const checked = await this.grantChange(authority.value, actor, change)
		if (checked.isErr()) return checked
		const { node, categoryId, value } = checked.value
		await this.database.transaction(async (tx) => {
			const key = and(
				eq(roleGrants.roleId, roleId),
				eq(roleGrants.node, node),
				categoryId === null ? isNull(roleGrants.categoryId) : eq(roleGrants.categoryId, categoryId),
			)
			if (value === null) {
				await tx.delete(roleGrants).where(key)
				return
			}
			if (!(await tx.select({ id: roles.id }).from(roles).where(eq(roles.id, roleId))).length) {
				await tx.insert(roles).values({
					id: roleId,
					name: BUILT_IN_NAMES[roleId] ?? roleId,
					weight: role.weight,
					parents: [...role.parents],
				})
			}
			await tx
				.insert(roleGrants)
				.values({ roleId, node, categoryId, value })
				.onConflictDoUpdate({
					target: [roleGrants.roleId, roleGrants.node, roleGrants.categoryId],
					set: { value },
				})
		})
		await this.load()
		return this.detail(roleId)
	}

	/** An account's assigned roles and own grants, unexpired. */
	async userPermissions(actor: Principal, userId: string): Promise<Outcome<UserPermissionsDto>> {
		const authority = this.authority(actor)
		if (authority.isErr()) return authority
		if (!isEntityId(userId)) return notFound('user')
		const now = new Date()
		const read = await this.database.read(async (db) => {
			const [user] = await db.select({ id: users.id }).from(users).where(eq(users.id, userId))
			if (!user) return null
			const roleRows = await db
				.select()
				.from(userRoles)
				.where(
					and(
						eq(userRoles.userId, userId),
						or(isNull(userRoles.expiresAt), gt(userRoles.expiresAt, now)),
					),
				)
			const grantRows = await db
				.select()
				.from(userGrants)
				.where(
					and(
						eq(userGrants.userId, userId),
						or(isNull(userGrants.expiresAt), gt(userGrants.expiresAt, now)),
					),
				)
				.orderBy(asc(userGrants.node))
			return { roleRows, grantRows }
		})
		if (read === null) return notFound('user')
		const order = this.ordered(read.roleRows.map((row) => row.role))
		return Result.ok({
			roles: order.map((roleId) => {
				const row = read.roleRows.find((candidate) => candidate.role === roleId)
				return { roleId, expiresAt: row?.expiresAt?.toISOString() ?? null }
			}),
			grants: read.grantRows.map(toGrant),
		})
	}

	async assignRole(
		actor: Principal,
		userId: string,
		roleId: string,
		expiresAt: string | null = null,
	): Promise<Outcome<void>> {
		const authority = this.authority(actor)
		if (authority.isErr()) return authority
		const checked = await this.mayChangeUser(authority.value, userId, roleId)
		if (checked.isErr()) return checked
		const expiry = parseExpiry(expiresAt)
		if (expiry === undefined) return invalid(errorDetail('role.expiry_invalid'))
		return this.assign(userId, roleId, expiry)
	}

	async unassignRole(actor: Principal, userId: string, roleId: string): Promise<Outcome<void>> {
		const authority = this.authority(actor)
		if (authority.isErr()) return authority
		const checked = await this.mayChangeUser(authority.value, userId, roleId)
		if (checked.isErr()) return checked
		return this.unassign(userId, roleId)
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
		const checked = await this.grantChange(authority.value, actor, change)
		if (checked.isErr()) return checked
		const { node, categoryId, value } = checked.value
		const expiry = parseExpiry(change.expiresAt ?? null)
		if (expiry === undefined) return invalid(errorDetail('role.expiry_invalid'))
		await this.database.transaction(async (tx) => {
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

	/** Gives an account a role (lasting unless `expiresAt`); replaces an earlier expiry. */
	async assign(
		userId: string,
		roleId: string,
		expiresAt: Date | null = null,
	): Promise<Outcome<void>> {
		if (!this.compiled.roles.has(roleId)) return invalid(errorDetail('role.unknown'))
		if (isImpliedRole(roleId)) return invalid(errorDetail('role.implied'))
		if (!isEntityId(userId)) return notFound('user')
		return this.database.transaction(async (tx) => {
			const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId))
			if (!user) return notFound('user')
			if (!(await tx.select({ id: roles.id }).from(roles).where(eq(roles.id, roleId))).length) {
				const role = this.compiled.roles.get(roleId)
				if (!role) return invalid(errorDetail('role.unknown'))
				await tx.insert(roles).values({
					id: roleId,
					name: BUILT_IN_NAMES[roleId] ?? roleId,
					weight: role.weight,
					parents: [...role.parents],
				})
			}
			await tx
				.insert(userRoles)
				.values({ userId, role: roleId, expiresAt })
				.onConflictDoUpdate({ target: [userRoles.userId, userRoles.role], set: { expiresAt } })
			return Result.ok(undefined)
		})
	}

	/** Takes a role away; the forum keeps at least one lasting admin. */
	async unassign(userId: string, roleId: string): Promise<Outcome<void>> {
		if (!isEntityId(userId)) return notFound('user')
		return this.database.transaction(async (tx) => {
			if (roleId === 'admin') {
				const now = new Date()
				const [others] = await tx
					.select({ value: count() })
					.from(userRoles)
					.where(
						and(
							eq(userRoles.role, 'admin'),
							ne(userRoles.userId, userId),
							or(isNull(userRoles.expiresAt), gt(userRoles.expiresAt, now)),
						),
					)
				const [held] = await tx
					.select({ value: count() })
					.from(userRoles)
					.where(and(eq(userRoles.role, 'admin'), eq(userRoles.userId, userId)))
				if ((held?.value ?? 0) > 0 && (others?.value ?? 0) === 0) {
					return invalid(errorDetail('role.last_admin'))
				}
			}
			await tx
				.delete(userRoles)
				.where(and(eq(userRoles.userId, userId), eq(userRoles.role, roleId)))
			return Result.ok(undefined)
		})
	}

	// ── Checks ─────────────────────────────────────────────────────────────────────────────

	private async detail(roleId: string): Promise<Outcome<RoleDetail>> {
		const found = this.details().find((role) => role.id === roleId)
		return found ? Result.ok(found) : invalid(errorDetail('role.unknown'))
	}

	private weightInvalid() {
		return invalid(
			errorDetail('role.weight_invalid', { min: ROLE_WEIGHT_MIN, max: ROLE_WEIGHT_MAX }),
		)
	}

	/** Checks the given fields; absent ones stay absent. */
	private fields(input: RolePatch, roleId: string | null): Outcome<RolePatch> {
		const out: { -readonly [K in keyof RolePatch]: RolePatch[K] } = {}
		if (input === null || typeof input !== 'object')
			return invalid(errorDetail('role.name_invalid'))
		if (input.name !== undefined || roleId === null) {
			const name = typeof input.name === 'string' ? input.name.trim() : ''
			if (name.length === 0 || name.length > NAME_MAX)
				return invalid(errorDetail('role.name_invalid'))
			out.name = name
		}
		if (input.description !== undefined) {
			if (typeof input.description !== 'string') return invalid(errorDetail('role.name_invalid'))
			out.description = input.description.trim().slice(0, DESCRIPTION_MAX)
		}
		if (input.weight !== undefined) {
			const weight = input.weight
			if (!Number.isSafeInteger(weight) || weight < ROLE_WEIGHT_MIN || weight > ROLE_WEIGHT_MAX) {
				return this.weightInvalid()
			}
			out.weight = weight
		}
		if (input.parents !== undefined) {
			if (!Array.isArray(input.parents) || !input.parents.every((id) => typeof id === 'string')) {
				return invalid(errorDetail('role.parent_invalid'))
			}
			out.parents = [...new Set(input.parents)]
		}
		if (input.color !== undefined) {
			if (input.color !== null && (typeof input.color !== 'string' || !COLOR.test(input.color))) {
				return invalid(errorDetail('role.color_invalid'))
			}
			out.color = input.color
		}
		if (input.badge !== undefined) out.badge = input.badge
		return Result.ok(out)
	}

	/** Unknown parents, or a parent that already inherits from `roleId`. */
	private parentsInvalid(roleId: string, parents: readonly string[]): Outcome<never> | null {
		for (const parent of parents) {
			if (parent === roleId || !this.compiled.roles.has(parent)) {
				return invalid(errorDetail('role.parent_invalid'))
			}
			if ((this.compiled.closure.get(parent) ?? []).some((role) => role.id === roleId)) {
				return invalid(errorDetail('role.parent_invalid'))
			}
		}
		return null
	}

	private async grantChange(
		authority: Authority,
		actor: Principal,
		change: GrantChange,
	): Promise<Outcome<{ node: string; categoryId: string | null; value: boolean | null }>> {
		const node = change?.node
		if (!isPermissionPattern(node)) return invalid(errorDetail('permission.node_invalid'))
		const value = change.value
		const categoryId = change.categoryId ?? null
		if (categoryId !== null) {
			if (!isEntityId(categoryId)) return notFound('category')
			const def = this.compiled.nodes.get(node)
			if (def && !def.contextual) return invalid(errorDetail('permission.node_invalid'))
			const [found] = await this.database.read((db) =>
				db.select({ id: categories.id }).from(categories).where(eq(categories.id, categoryId)),
			)
			if (!found) return notFound('category')
		}
		if (!this.mayGrant(authority, actor, node)) return forbidden(errorDetail('role.grant_unheld'))
		return Result.ok({ node, categoryId, value })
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
			!this.below(authority, role.weight) ||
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
	if (typeof value !== 'string') return undefined
	const time = Date.parse(value)
	if (!Number.isFinite(time) || time <= Date.now()) return undefined
	return new Date(time)
}
