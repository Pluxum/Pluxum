import { GUEST, type Principal } from '@pluxum/domain'
import { ForumCorePlugin, type ForumResult } from '@pluxum/core'
import { BasePlugin, Plugin } from '@pluxel/core'
import { postgres } from '@pluxel/services/pg'
import { pglite } from '@pluxel/services/pg/pglite'
import { createTestHost } from '@pluxel/test'
import { describe, expect, it } from 'vitest'

const createHost = () => createTestHost({ services: [postgres(pglite({ dataDir: 'memory://' }))] })

async function codeOf(pending: Promise<ForumResult<unknown>> | ForumResult<unknown>) {
	const result = await pending
	return result.isErr() ? result.error.key : undefined
}

function idOf(principal: Principal): string {
	if (principal.userId === null) throw new Error('not an account')
	return principal.userId
}

async function signUp(core: ForumCorePlugin, name: string): Promise<Principal> {
	const user = (await core.ensureUser({ subject: `test:${name}`, displayName: name })).unwrap()
	return core.principalOf(user.id)
}

async function seed(core: ForumCorePlugin) {
	const admin = await signUp(core, 'Admin')
	;(await core.grantRole(idOf(admin), 'admin')).unwrap()
	return {
		admin: await core.principalOf(idOf(admin)),
		alice: await signUp(core, 'Alice'),
		bob: await signUp(core, 'Bob'),
		category: (
			await core.createCategory(await core.principalOf(idOf(admin)), { name: 'General' })
		).unwrap(),
	}
}

/** A plugin with nodes of its own and a palette command behind one. */
@Plugin()
class PollsPermissionsPlugin extends BasePlugin {
	constructor(private readonly core: ForumCorePlugin) {
		super()
	}

	protected override init(): void {
		this.ctx.effects.defer(
			this.core.registerPermissions({
				id: 'test-polls',
				label: '投票',
				nodes: [
					{
						node: 'polls.close-any',
						label: '关闭任何投票',
						default: 'moderator',
						contextual: true,
					},
					{ node: 'polls.export', label: '导出', default: null },
				],
			}),
		)
		this.ctx.effects.defer(
			this.core.registerPaletteCommands({
				id: 'test-polls',
				commands: [
					{ id: 'export', label: '导出投票', href: '/polls/export', permission: 'polls.export' },
					{ id: 'mine', label: '我的投票', href: '/polls/mine', signedIn: true },
				],
			}),
		)
	}
}

describe('roles and permission nodes', () => {
	it('creates custom roles that inherit, and lets them override per category', async () => {
		await using host = await createHost()
		const core = await host.start(ForumCorePlugin.nodeAddress())
		const { admin, alice, category } = await seed(core)

		expect(await codeOf(core.createRole(admin, { id: 'Bad id', name: 'x', weight: 300 }))).toBe(
			'role.id_invalid',
		)
		// Duplicate weights are allowed, and uppercase hex colors normalize to lowercase.
		const peer = (
			await core.createRole(admin, {
				id: 'mod-peer',
				name: '协管同级',
				weight: 500,
				color: '#AABBCC',
			})
		).unwrap()
		expect(peer.weight).toBe(500)
		expect(peer.color).toBe('#aabbcc')

		// Auto-derived IDs work when omitted.
		const autoRole = (await core.createRole(admin, { name: 'Auto Role', weight: 150 })).unwrap()
		expect(autoRole.id).toBe('auto-role')

		const veteran = (
			await core.createRole(admin, { id: 'veteran', name: '老会员', weight: 200, badge: true })
		).unwrap()
		expect(veteran.parents).toEqual([])
		expect(core.roleList().map((role) => role.id)).toEqual([
			'admin',
			'mod-peer',
			'moderator',
			'veteran',
			'auto-role',
			'member',
			'guest',
		])

		// Veterans may pin and lock in General only.
		;(
			await core.setRoleGrant(admin, 'veteran', {
				node: 'thread.moderate',
				categoryId: category.id,
				value: true,
			})
		).unwrap()
		;(await core.grantRole(idOf(alice), 'veteran')).unwrap()
		const vet = await core.principalOf(idOf(alice))
		expect(vet.roles).toEqual(['member', 'veteran'])
		expect(core.can(vet, 'thread.moderate', { categoryId: category.id })).toBe(true)
		expect(core.can(vet, 'thread.moderate')).toBe(false)
		expect(core.explainPermission(vet, 'thread.moderate', category.id).source).toEqual({
			kind: 'role',
			roleId: 'veteran',
			pattern: 'thread.moderate',
			categoryId: category.id,
		})

		// A cycle is refused; deleting a role hands its heirs its own parents.
		;(
			await core.createRole(admin, {
				id: 'mentor',
				name: '导师',
				weight: 300,
				parents: ['veteran'],
			})
		).unwrap()
		expect(await codeOf(core.updateRole(admin, 'veteran', { parents: ['mentor'] }))).toBe(
			'role.parent_invalid',
		)
		expect(await codeOf(core.updateRole(admin, 'moderator', { weight: 600 }))).toBe('role.built_in')
		;(await core.deleteRole(admin, 'veteran')).unwrap()
		expect(
			core
				.roleDetails(admin)
				.unwrap()
				.find((role) => role.id === 'mentor')?.parents,
		).toEqual([])
		expect((await core.principalOf(idOf(alice))).roles).toEqual(['member'])
	})

	it('lets accounts hold roles and grants that lapse', async () => {
		await using host = await createHost()
		const core = await host.start(ForumCorePlugin.nodeAddress())
		const { admin, alice, category } = await seed(core)

		expect(
			await codeOf(
				core.assignRole(admin, idOf(alice), 'moderator', new Date(Date.now() - 1000).toISOString()),
			),
		).toBe('role.expiry_invalid')
		const soon = new Date(Date.now() + 60_000).toISOString()
		;(await core.assignRole(admin, idOf(alice), 'moderator', soon)).unwrap()
		expect((await core.principalOf(idOf(alice))).roles).toEqual(['member', 'moderator'])
		expect((await core.userRoles(admin, idOf(alice))).unwrap()).toMatchObject({
			roles: [{ roleId: 'moderator', categoryId: null, expiresAt: soon }],
			canManage: true,
		})

		// A personal deny beats every role.
		;(
			await core.setUserGrant(admin, idOf(alice), {
				node: 'post.create',
				categoryId: category.id,
				value: false,
				expiresAt: soon,
			})
		).unwrap()
		const muted = await core.principalOf(idOf(alice))
		expect(core.can(muted, 'post.create', { categoryId: category.id })).toBe(false)
		expect(core.can(muted, 'post.create')).toBe(true)
		expect(core.explainPermission(muted, 'post.create', category.id).source?.kind).toBe('user')

		expect(await codeOf(core.assignRole(admin, idOf(alice), 'member'))).toBe('role.implied')
		expect(
			await codeOf(
				core.setUserGrant(admin, idOf(alice), {
					node: 'user.edit.any',
					categoryId: category.id,
					value: true,
				}),
			),
		).toBe('permission.node_invalid')
	})

	it('keeps managers below themselves and the forum with an admin', async () => {
		await using host = await createHost()
		const core = await host.start(ForumCorePlugin.nodeAddress())
		const { admin, alice, bob } = await seed(core)

		expect(await codeOf(core.createRole(alice, { id: 'x', name: 'x', weight: 50 }))).toBe(
			'permission.denied',
		)
		expect(await codeOf(core.createRole(GUEST, { id: 'xx', name: 'x', weight: 50 }))).toBe(
			'auth.required',
		)

		// A moderator who may manage roles: only below the moderator, only what they hold.
		;(
			await core.setRoleGrant(admin, 'moderator', {
				node: 'roles.manage',
				categoryId: null,
				value: true,
			})
		).unwrap()
		;(await core.grantRole(idOf(alice), 'moderator')).unwrap()
		const manager = await core.principalOf(idOf(alice))
		expect(core.can(manager, 'roles.manage')).toBe(true)
		expect(await codeOf(core.createRole(manager, { id: 'senior', name: 'x', weight: 700 }))).toBe(
			'role.outranked',
		)
		;(await core.createRole(manager, { id: 'helper', name: '助手', weight: 300 })).unwrap()
		;(
			await core.setRoleGrant(manager, 'helper', {
				node: 'thread.moderate',
				categoryId: null,
				value: true,
			})
		).unwrap()
		expect(
			await codeOf(
				core.setRoleGrant(manager, 'helper', {
					node: 'category.manage',
					categoryId: null,
					value: true,
				}),
			),
		).toBe('role.grant_unheld')
		expect(
			await codeOf(
				core.setRoleGrant(manager, 'helper', { node: '*', categoryId: null, value: true }),
			),
		).toBe('role.grant_unheld')
		expect(await codeOf(core.assignRole(manager, idOf(bob), 'moderator'))).toBe('role.outranked')
		;(await core.assignRole(manager, idOf(bob), 'helper')).unwrap()
		expect(await codeOf(core.unassignRole(manager, idOf(admin), 'admin'))).toBe('role.outranked')
		const assignable = (await core.userRoles(manager, idOf(bob))).unwrap().assignable
		expect(assignable.map((role) => role.id)).toEqual(['helper'])

		// Admins are not bound by weight, but the last admin stays.
		expect(await codeOf(core.unassignRole(admin, idOf(admin), 'admin'))).toBe('role.last_admin')
		;(await core.assignRole(admin, idOf(bob), 'admin')).unwrap()
		;(await core.unassignRole(admin, idOf(admin), 'admin')).unwrap()
		expect(core.outranks(await core.principalOf(idOf(bob)), manager)).toBe(true)

		// Bob is now the sole permanent admin: turning Bob temporary is refused as last_admin.
		const future = new Date(Date.now() + 60_000).toISOString()
		expect(
			await codeOf(core.assignRole(await core.principalOf(idOf(bob)), idOf(bob), 'admin', future)),
		).toBe('role.last_admin')
	})

	it('enforces parent weight invariants, privilege escalation guards, restrictive roles, and guest boundaries', async () => {
		await using host = await createHost()
		const core = await host.start(ForumCorePlugin.nodeAddress())
		const { admin, alice, bob, category } = await seed(core)

		// Grant roles.manage to moderator, and make Alice a moderator.
		;(
			await core.setRoleGrant(admin, 'moderator', {
				node: 'roles.manage',
				categoryId: null,
				value: true,
			})
		).unwrap()
		;(await core.grantRole(idOf(alice), 'moderator')).unwrap()
		const manager = await core.principalOf(idOf(alice))

		// Non-admin manager cannot inherit admin or moderator (even if weight <= manager weight).
		expect(
			await codeOf(
				core.createRole(manager, { id: 'escalate1', name: 'E1', weight: 400, parents: ['admin'] }),
			),
		).toBe('role.parent_invalid')
		expect(
			await codeOf(
				core.createRole(manager, {
					id: 'escalate2',
					name: 'E2',
					weight: 400,
					parents: ['moderator'],
				}),
			),
		).toBe('role.parent_invalid')

		// Parent weight cannot exceed child weight, and parent weight cannot drop below child weight.
		;(await core.createRole(admin, { id: 'parent-r', name: 'P', weight: 300 })).unwrap()
		expect(
			await codeOf(
				core.createRole(admin, { id: 'child-r', name: 'C', weight: 200, parents: ['parent-r'] }),
			),
		).toBe('role.parent_invalid')
		;(
			await core.createRole(admin, { id: 'child-r', name: 'C', weight: 400, parents: ['parent-r'] })
		).unwrap()
		expect(await codeOf(core.updateRole(admin, 'parent-r', { weight: 450 }))).toBe(
			'role.parent_invalid',
		)
		// Dropping a higher-weight parent? No, increasing parent-r weight above 400 failed; lowering child-r below 300 also fails:
		expect(await codeOf(core.updateRole(admin, 'child-r', { weight: 250 }))).toBe(
			'role.parent_invalid',
		)

		// mayGrant: non-admin manager can set deny and clear allow on unheld nodes, but cannot remove an admin's deny.
		;(await core.createRole(manager, { id: 'restricted', name: '受限', weight: 50 })).unwrap()
		;(
			await core.setRoleGrant(manager, 'restricted', {
				node: 'category.manage',
				categoryId: null,
				value: false,
			})
		).unwrap()
		expect(
			await codeOf(
				core.setRoleGrant(manager, 'restricted', {
					node: 'category.manage',
					categoryId: null,
					value: null,
				}),
			),
		).toBe('role.grant_unheld')
		;(
			await core.setRoleGrant(manager, 'restricted', {
				node: 'post.create',
				categoryId: null,
				value: false,
			})
		).unwrap()
		;(await core.grantRole(idOf(bob), 'restricted')).unwrap()
		const restrictedBob = await core.principalOf(idOf(bob))
		expect(core.can(restrictedBob, 'post.create')).toBe(false)

		// mayGrant checks the requested categoryId context.
		;(
			await core.setRoleGrant(admin, 'moderator', {
				node: 'thread.moderate',
				categoryId: category.id,
				value: false,
			})
		).unwrap()
		const updatedManager = await core.principalOf(idOf(alice))
		expect(
			await codeOf(
				core.setRoleGrant(updatedManager, 'restricted', {
					node: 'thread.moderate',
					categoryId: category.id,
					value: true,
				}),
			),
		).toBe('role.grant_unheld')

		// Clearing an allow (true -> null) on a node the manager doesn't currently hold is permitted.
		;(
			await core.setRoleGrant(admin, 'restricted', {
				node: 'category.manage',
				categoryId: null,
				value: true,
			})
		).unwrap()
		;(
			await core.setRoleGrant(updatedManager, 'restricted', {
				node: 'category.manage',
				categoryId: null,
				value: null,
			})
		).unwrap()

		// GUEST is always blocked on category.manage, roles.manage, and thread.moderate.
		await core.setRoleGrantsBatch(admin, [
			{ roleId: 'guest', change: { node: 'category.manage', categoryId: null, value: true } },
			{ roleId: 'guest', change: { node: 'roles.manage', categoryId: null, value: true } },
			{ roleId: 'guest', change: { node: 'thread.moderate', categoryId: null, value: true } },
		])
		expect(core.can(GUEST, 'category.manage')).toBe(false)
		expect(core.can(GUEST, 'roles.manage')).toBe(false)
		expect(core.can(GUEST, 'thread.moderate', { categoryId: category.id })).toBe(false)
	})

	it('supports category-scoped roles, batch grant updates, queries, cascade deletion, and trace', async () => {
		await using host = await createHost()
		const core = await host.start(ForumCorePlugin.nodeAddress())
		const { admin, alice, bob, category } = await seed(core)
		const other = (await core.createCategory(admin, { name: 'Other' })).unwrap()

		// Scoping admin to a category is disallowed.
		expect(await codeOf(core.assignRole(admin, idOf(alice), 'admin', null, category.id))).toBe(
			'role.built_in',
		)

		// Assign moderator only in `category`.
		;(await core.assignRole(admin, idOf(alice), 'moderator', null, category.id)).unwrap()
		const alicePrincipal = await core.principalOf(idOf(alice))
		expect(core.can(alicePrincipal, 'thread.moderate', { categoryId: category.id })).toBe(true)
		expect(core.can(alicePrincipal, 'thread.moderate', { categoryId: other.id })).toBe(false)
		expect(core.can(alicePrincipal, 'thread.moderate')).toBe(false)

		// Member/scoped query helpers & listUsers filter.
		expect((await core.roleMemberCounts()).get('moderator')).toBe(1)
		expect((await core.categoryScopedMemberCounts()).get(category.id)).toBe(1)
		expect((await core.roleMembers(admin, 'moderator')).unwrap()).toMatchObject([
			{ userId: idOf(alice), categoryId: category.id },
		])
		expect((await core.categoryMembers(admin, category.id)).unwrap()).toMatchObject([
			{ userId: idOf(alice), roleId: 'moderator', categoryId: category.id },
		])
		const filteredUsers = await core.listUsers({ roleId: 'moderator' })
		expect(filteredUsers.items.map((u) => u.id)).toEqual([idOf(alice)])
		expect(filteredUsers.items[0]?.scopedRoles).toEqual([
			{ roleId: 'moderator', categoryId: category.id },
		])

		// Batch grants: deny member in category, allow admin in category, revoke post.react on member.
		;(
			await core.setRoleGrantsBatch(admin, [
				{
					roleId: 'guest',
					change: { node: 'category.view', categoryId: category.id, value: false },
				},
				{
					roleId: 'member',
					change: { node: 'category.view', categoryId: category.id, value: false },
				},
				{ roleId: 'member', change: { node: 'post.react', categoryId: null, value: false } },
			])
		).unwrap()
		// Re-batch deleting guest override and setting moderator allow in category.
		;(
			await core.setRoleGrantsBatch(admin, [
				{
					roleId: 'guest',
					change: { node: 'category.view', categoryId: category.id, value: null },
				},
				{
					roleId: 'moderator',
					change: { node: 'category.view', categoryId: category.id, value: true },
				},
			])
		).unwrap()

		const explained = core.explainPermission(alicePrincipal, 'category.view', category.id, true)
		expect(explained.value).toBe(true)
		expect(explained.trace?.some((step) => step.decided && step.tier === 'category-role')).toBe(
			true,
		)
		expect(
			core.can(await core.principalOf(idOf(bob)), 'category.view', { categoryId: category.id }),
		).toBe(false)

		// Deleting category cascades scoped user_roles.
		;(await core.deleteCategory(admin, category.id)).unwrap()
		expect((await core.categoryScopedMemberCounts()).get(category.id)).toBeUndefined()
		expect((await core.userRoles(admin, idOf(alice))).unwrap().roles).toEqual([])
	})

	it('takes nodes from running plugins, by their defaults, and forgets them when they stop', async () => {
		await using host = await createHost()
		const core = await host.start(ForumCorePlugin.nodeAddress())
		const { admin, alice, category } = await seed(core)
		await host.start(PollsPermissionsPlugin.nodeAddress())
		;(await core.grantRole(idOf(alice), 'moderator')).unwrap()
		const mod = await core.principalOf(idOf(alice))

		expect(core.permissionGroups().map((group) => group.id)).toEqual(['forum-core', 'test-polls'])
		expect(core.can(mod, 'polls.close-any', { categoryId: category.id })).toBe(true)
		expect(core.can(admin, 'polls.export')).toBe(false)
		expect(core.permissionsOf(mod)).toContain('polls.close-any')
		expect(core.paletteCommandsFor(GUEST).map((command) => command.id)).toEqual([])
		expect(core.paletteCommandsFor(mod).map((command) => command.id)).toEqual(['test-polls.mine'])

		;(
			await core.setRoleGrant(admin, 'admin', { node: 'polls.*', categoryId: null, value: true })
		).unwrap()
		expect(core.can(admin, 'polls.export')).toBe(true)
		expect(core.paletteCommandsFor(admin).map((command) => command.id)).toEqual([
			'test-polls.export',
			'test-polls.mine',
		])

		// Unregistered nodes are refused, whatever a wildcard says; the grant stays for later.
		await host.stop(PollsPermissionsPlugin.nodeAddress())
		expect(core.can(admin, 'polls.export')).toBe(false)
		expect(
			core
				.roleDetails(admin)
				.unwrap()
				.find((role) => role.id === 'admin')?.grants,
		).toEqual([{ node: 'polls.*', categoryId: null, value: true }])
	})

	it('drops a category’s grants with it', async () => {
		await using host = await createHost()
		const core = await host.start(ForumCorePlugin.nodeAddress())
		const { admin } = await seed(core)
		const empty = (await core.createCategory(admin, { name: 'Empty' })).unwrap()
		;(
			await core.setRoleGrant(admin, 'guest', {
				node: 'category.view',
				categoryId: empty.id,
				value: false,
			})
		).unwrap()
		;(await core.deleteCategory(admin, empty.id)).unwrap()
		expect(
			core
				.roleDetails(admin)
				.unwrap()
				.find((role) => role.id === 'guest')?.grants,
		).toEqual([])
	})

	it('prevents denying critical admin lockout nodes on the built-in admin role', async () => {
		await using host = await createHost()
		const core = await host.start(ForumCorePlugin.nodeAddress())
		const { admin, category } = await seed(core)

		expect(
			await codeOf(
				core.setRoleGrant(admin, 'admin', { node: 'roles.manage', categoryId: null, value: false }),
			),
		).toBe('role.built_in')
		expect(
			await codeOf(
				core.setRoleGrant(admin, 'admin', { node: '*', categoryId: null, value: false }),
			),
		).toBe('role.built_in')
		expect(
			await codeOf(
				core.setRoleGrant(admin, 'admin', {
					node: 'category.view',
					categoryId: category.id,
					value: false,
				}),
			),
		).toBe('role.built_in')
	})
})
