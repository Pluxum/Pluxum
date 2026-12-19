// `/api/forum/admin/*`: site settings, categories, accounts, roles and grants for /admin.
// The caller acts as themselves: every route needs `admin.access`, and each change also passes
// the core's own check (`category.manage`, `roles.manage`, weight limits, lockout guards).
import { BRAND_ASSET_RULES } from '../brand.ts'
import type { ForumApi } from '../forum-api.ts'
import {
	BRAND_ASSET_KINDS,
	failure as keyed,
	GUEST,
	isBrandAssetKind,
	isNodeGuestEligible,
	ROLE_WEIGHT_MAX,
	ROLE_WEIGHT_MIN,
	type AdminBrandAssetDto,
	type AdminCategoryDto,
	type AdminPermissionCheckDto,
	type AdminRolesDto,
	type AdminUserPageDto,
	type AdminUserPermissionsDto,
	type PermissionGrant,
	type Principal,
} from '@pluxum/domain'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { ApiFailure, noContent, validateJson, validateQuery, valueOf } from './http.ts'

export type AdminRouteDeps = Readonly<{
	forum: ForumApi
	/** Who a read acts as. */
	viewer: (request: Request) => Promise<Principal>
	/** Who a write acts as; refuses cross-site requests. */
	actor: (request: Request) => Promise<Principal>
}>

const id = z.string().regex(/^[0-9a-f-]{36}$/i)
const roleId = z.string().min(1).max(64)
const iso = z.string().max(40)

const grantChange = z.object({
	node: z.string().min(1).max(130),
	categoryId: id.nullable(),
	value: z.boolean().nullable(),
	expiresAt: iso.nullable().optional(),
})

const roleFields = {
	name: z.string().max(64),
	description: z.string().max(400).optional(),
	weight: z.number().int().optional(),
	parents: z.array(roleId).max(32).optional(),
	color: z.string().max(16).nullable().optional(),
	badge: z.boolean().optional(),
}
const createRoleBody = z.object({ id: roleId.optional(), ...roleFields })
const updateRoleBody = z.object(roleFields).partial()

const usersQuery = z.object({
	query: z.string().max(64).optional(),
	page: z.string().regex(/^\d+$/).optional(),
	roleId: roleId.optional(),
})

const permissionCheckBody = z.object({
	target: z.discriminatedUnion('kind', [
		z.object({ kind: z.literal('guest') }),
		z.object({ kind: z.literal('user'), userId: id }),
		z.object({ kind: z.literal('role'), roleId }),
	]),
	node: z.string().min(1).max(130),
	categoryId: id.nullable(),
})

function grantDto(grant: PermissionGrant) {
	return {
		node: grant.node,
		categoryId: grant.categoryId,
		value: grant.value,
		expiresAt: grant.expiresAt ?? null,
	}
}

/** A member holding just this role, for simulated checks. */
function previewPrincipal(role: string): Principal {
	if (role === 'guest') return GUEST
	return { userId: '__preview__', roles: role === 'member' ? ['member'] : ['member', role] }
}

const tooLarge = (maxBytes: number) =>
	new ApiFailure(
		413,
		keyed('invalid', 'upload.file_too_large', { limit: `${Math.round(maxBytes / 1024)} KB` }),
	)

type AdminEnv = { Variables: { principal: Principal } }

export function adminRoutes({ forum, viewer, actor }: AdminRouteDeps): Hono<AdminEnv> {
	const app = new Hono<AdminEnv>()

	app.use('*', async (c, next) => {
		const read = c.req.method === 'GET' || c.req.method === 'HEAD'
		const principal = await (read ? viewer : actor)(c.req.raw)
		if (!forum.can(principal, 'admin.access')) {
			throw new ApiFailure(
				principal.userId === null ? 401 : 403,
				principal.userId === null
					? keyed('unauthenticated', 'auth.required')
					: keyed('forbidden', 'permission.denied'),
			)
		}
		c.set('principal', principal)
		c.header('cache-control', 'private, no-store')
		return next()
	})

	// ── Site ──────────────────────────────────────────────────────────────────────────────────

	app.get('/brand', (c) => {
		const site = forum.site()
		const list: AdminBrandAssetDto[] = BRAND_ASSET_KINDS.map((kind) => {
			const meta = forum.brandAssetMeta(kind)
			return {
				kind,
				url: site.brand[kind],
				type: meta?.type ?? null,
				size: meta?.size ?? null,
				accept: [...BRAND_ASSET_RULES[kind].types],
				maxBytes: BRAND_ASSET_RULES[kind].maxBytes,
			}
		})
		return c.json(list)
	})

	const largestBrandAsset = Math.max(
		...BRAND_ASSET_KINDS.map((kind) => BRAND_ASSET_RULES[kind].maxBytes),
	)
	app.put(
		'/brand/:kind',
		bodyLimit({
			maxSize: largestBrandAsset,
			onError: () => {
				throw tooLarge(largestBrandAsset)
			},
		}),
		async (c) => {
			const kind = c.req.param('kind')
			if (!isBrandAssetKind(kind)) throw new ApiFailure(404, keyed('not_found', 'route.not_found'))
			const bytes = new Uint8Array(await c.req.arrayBuffer())
			if (bytes.byteLength > BRAND_ASSET_RULES[kind].maxBytes) {
				throw tooLarge(BRAND_ASSET_RULES[kind].maxBytes)
			}
			const refused = await forum.setBrandAsset(kind, bytes)
			if (refused !== null) throw new ApiFailure(422, { code: 'invalid', message: refused })
			return new Response(null, { status: 204 })
		},
	)

	app.delete('/brand/:kind', async (c) => {
		const kind = c.req.param('kind')
		if (!isBrandAssetKind(kind)) throw new ApiFailure(404, keyed('not_found', 'route.not_found'))
		await forum.removeBrandAsset(kind)
		return new Response(null, { status: 204 })
	})

	// ── Categories (create, edit and delete go through `/categories`) ─────────────────────────

	app.get('/categories', async (c) => {
		const principal = c.get('principal')
		const overrides = new Map<string, number>()
		for (const role of forum.roleDetails(principal).unwrapOr([])) {
			for (const grant of role.grants) {
				if (grant.categoryId !== null) {
					overrides.set(grant.categoryId, (overrides.get(grant.categoryId) ?? 0) + 1)
				}
			}
		}
		const [list, scoped] = await Promise.all([
			forum.listCategories(principal),
			forum.categoryScopedMemberCounts(),
		])
		const dto: AdminCategoryDto[] = list.map((category) => ({
			id: category.id,
			slug: category.slug,
			name: category.name,
			description: category.description,
			kind: category.kind,
			position: category.position,
			threadCount: category.threadCount,
			postCount: category.postCount,
			overrides: overrides.get(category.id) ?? 0,
			scopedMembers: scoped.get(category.id) ?? 0,
		}))
		return c.json(dto)
	})

	/** Swaps a board with its neighbouring board, then renumbers boards 10, 20, 30, ... */
	app.post(
		'/categories/:id/move',
		validateJson(z.object({ direction: z.enum(['up', 'down']) })),
		async (c) => {
			const principal = c.get('principal')
			const order = (await forum.listCategories(principal)).filter(
				(category) => category.kind === 'board',
			)
			const index = order.findIndex((category) => category.id === c.req.param('id'))
			if (index === -1)
				throw new ApiFailure(404, keyed('not_found', 'entity.not_found', { entity: 'category' }))
			const target = c.req.valid('json').direction === 'up' ? index - 1 : index + 1
			const moved = order[index]
			const other = order[target]
			if (moved && other) {
				order[index] = other
				order[target] = moved
			}
			const results = await Promise.all(
				order.flatMap((category, i) =>
					category.position === (i + 1) * 10
						? []
						: [forum.updateCategory(principal, category.id, { position: (i + 1) * 10 })],
				),
			)
			for (const result of results) valueOf(result)
			return new Response(null, { status: 204 })
		},
	)

	app.get('/categories/:id/members', async (c) =>
		c.json(valueOf(await forum.categoryMembers(c.get('principal'), c.req.param('id')))),
	)

	// ── Accounts ──────────────────────────────────────────────────────────────────────────────

	app.get('/users', validateQuery(usersQuery), async (c) => {
		const query = c.req.valid('query')
		const page = await forum.listUsers({
			query: query.query ?? '',
			page: query.page === undefined ? 1 : Math.max(1, Number(query.page)),
			pageSize: 20,
			...(query.roleId ? { roleId: query.roleId } : {}),
		})
		const dto: AdminUserPageDto = page
		return c.json(dto)
	})

	app.get('/users/:id/permissions', async (c) => {
		const found = valueOf(await forum.userPermissions(c.get('principal'), c.req.param('id')))
		const dto: AdminUserPermissionsDto = {
			roles: found.roles.map((role) => ({
				roleId: role.roleId,
				categoryId: role.categoryId,
				expiresAt: role.expiresAt,
			})),
			grants: found.grants.map(grantDto),
		}
		return c.json(dto)
	})

	app.put('/users/:id/grants', validateJson(grantChange), async (c) =>
		noContent(await forum.setUserGrant(c.get('principal'), c.req.param('id'), c.req.valid('json'))),
	)

	// ── Roles and grants (assignments go through `/users/:id/roles/:role`) ────────────────────

	app.get('/roles', async (c) => {
		const principal = c.get('principal')
		const roles = valueOf(forum.roleDetails(principal))
		const [categories, members] = await Promise.all([
			forum.listCategories(principal),
			forum.roleMemberCounts(),
		])
		const dto: AdminRolesDto = {
			roles: roles.map((role) => ({
				id: role.id,
				name: role.name,
				description: role.description,
				weight: role.weight,
				parents: [...role.parents],
				color: role.color,
				badge: role.badge,
				builtIn: role.builtIn,
				memberCount: members.get(role.id) ?? 0,
				grants: role.grants.map(grantDto),
			})),
			groups: forum.permissionGroups().map((group) => ({
				id: group.id,
				label: group.label,
				nodes: group.nodes.map((node) => ({
					node: node.node,
					label: node.label,
					description: node.description ?? '',
					default: node.default,
					contextual: node.contextual,
					guestAllowed: isNodeGuestEligible(node),
				})),
			})),
			categories: categories.map((category) => ({ id: category.id, name: category.name })),
			weightRange: { min: ROLE_WEIGHT_MIN, max: ROLE_WEIGHT_MAX },
		}
		return c.json(dto)
	})

	app.post('/roles', validateJson(createRoleBody), async (c) =>
		c.json(valueOf(await forum.createRole(c.get('principal'), c.req.valid('json'))), 201),
	)

	app.patch('/roles/:role', validateJson(updateRoleBody), async (c) =>
		c.json(
			valueOf(await forum.updateRole(c.get('principal'), c.req.param('role'), c.req.valid('json'))),
		),
	)

	app.delete('/roles/:role', async (c) =>
		noContent(await forum.deleteRole(c.get('principal'), c.req.param('role'))),
	)

	app.put('/roles/:role/grants', validateJson(grantChange), async (c) =>
		c.json(
			valueOf(
				await forum.setRoleGrant(c.get('principal'), c.req.param('role'), c.req.valid('json')),
			),
		),
	)

	app.post(
		'/roles/grants',
		validateJson(z.array(z.object({ roleId, change: grantChange })).max(500)),
		async (c) => noContent(await forum.setRoleGrantsBatch(c.get('principal'), c.req.valid('json'))),
	)

	app.get('/roles/:role/members', async (c) =>
		c.json(valueOf(await forum.roleMembers(c.get('principal'), c.req.param('role')))),
	)

	/** What a principal would be allowed, and which grant decided it. Needs `roles.manage`. */
	app.post('/permissions/check', validateJson(permissionCheckBody), async (c) => {
		valueOf(forum.roleDetails(c.get('principal')))
		const { target, node, categoryId } = c.req.valid('json')
		const subject =
			target.kind === 'guest'
				? GUEST
				: target.kind === 'user'
					? await forum.principalOf(target.userId)
					: previewPrincipal(target.roleId)
		const dto: AdminPermissionCheckDto = {
			allowed: forum.can(subject, node, categoryId === null ? {} : { categoryId }),
			resolution: forum.explainPermission(subject, node, categoryId, true),
		}
		return c.json(dto)
	})

	return app
}
