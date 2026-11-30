import { describe, expect, it } from 'vitest'
import {
	compileModel,
	CORE_PERMISSION_NODES,
	corePermissionPolicy,
	evaluatePolicies,
	expandRoles,
	GUEST,
	isNodeGuestEligible,
	isPermissionPattern,
	outranks,
	patternsOf,
	resolvePermission,
	type ForumResource,
	type PermissionGrant,
	type PermissionModel,
	type PermissionNodeDef,
	type PermissionPolicy,
	type Principal,
	type RoleDef,
} from '@pluxum/domain'

const member: Principal = { userId: 'u-member', roles: ['member'] }
const moderator: Principal = { userId: 'u-mod', roles: ['member', 'moderator'] }
const admin: Principal = { userId: 'u-admin', roles: ['member', 'admin'] }

const pluginNodes: PermissionNodeDef[] = [
	{ node: 'messages.contact-anyone', label: '', default: 'moderator', contextual: false },
	{ node: 'polls.close.any', label: '', default: null, contextual: true },
	{ node: 'public.feature', label: '', default: null, contextual: true, guestAllowed: true },
]
const nodes = [...CORE_PERMISSION_NODES, ...pluginNodes]

const grant = (
	node: string,
	value: boolean,
	categoryId: string | null = null,
): PermissionGrant => ({
	node,
	value,
	categoryId,
})
const role = (id: string, weight: number, parents: string[], grants: PermissionGrant[] = []) =>
	({ id, weight, parents, grants }) satisfies RoleDef

const can = (
	model: PermissionModel,
	principal: Principal,
	action: string,
	resource: ForumResource = {},
) =>
	evaluatePolicies([corePermissionPolicy], {
		principal,
		action,
		resource,
		guestAllowed: isNodeGuestEligible(model.nodes.get(action)),
		has: (node) =>
			resolvePermission(model, principal, node, { categoryId: resource.categoryId }).value,
	})

const plain = compileModel([], nodes)

describe('core policy with the default grants', () => {
	it('lets everyone read and only members write', () => {
		expect(can(plain, GUEST, 'thread.view')).toBe(true)
		expect(can(plain, GUEST, 'thread.create')).toBe(false)
		expect(can(plain, GUEST, 'post.create')).toBe(false)
		expect(can(plain, member, 'thread.create')).toBe(true)
		expect(can(plain, member, 'post.create')).toBe(true)
	})

	it('limits edits and deletes to the author or staff', () => {
		expect(can(plain, member, 'post.edit', { authorId: 'u-member' })).toBe(true)
		expect(can(plain, member, 'post.edit', { authorId: 'u-other' })).toBe(false)
		expect(can(plain, member, 'thread.delete', { authorId: 'u-other' })).toBe(false)
		expect(can(plain, moderator, 'post.delete', { authorId: 'u-other' })).toBe(true)
		// A guest never matches an anonymous author.
		expect(can(plain, GUEST, 'post.edit', { authorId: null })).toBe(false)
	})

	it('freezes a locked thread for members but not for staff', () => {
		expect(can(plain, member, 'post.create', { locked: true })).toBe(false)
		expect(can(plain, member, 'post.edit', { authorId: 'u-member', locked: true })).toBe(false)
		expect(can(plain, moderator, 'post.create', { locked: true })).toBe(true)
	})

	it('reserves moderation for staff, categories and roles for admins', () => {
		expect(can(plain, member, 'thread.moderate')).toBe(false)
		expect(can(plain, moderator, 'thread.moderate')).toBe(true)
		expect(can(plain, moderator, 'category.manage')).toBe(false)
		expect(can(plain, admin, 'category.manage')).toBe(true)
		expect(can(plain, moderator, 'roles.manage')).toBe(false)
		expect(can(plain, admin, 'roles.manage')).toBe(true)
		expect(can(plain, member, 'user.edit', { userId: 'u-member' })).toBe(true)
		expect(can(plain, member, 'user.edit', { userId: 'u-other' })).toBe(false)
		expect(can(plain, moderator, 'user.edit', { userId: 'u-other' })).toBe(false)
		expect(can(plain, admin, 'user.edit', { userId: 'u-other' })).toBe(true)
		expect(can(plain, GUEST, 'user.edit', { userId: null })).toBe(false)
	})

	it('opens plugin nodes by their declared default, and none without one', () => {
		expect(can(plain, member, 'messages.contact-anyone')).toBe(false)
		expect(can(plain, moderator, 'messages.contact-anyone')).toBe(true)
		expect(can(plain, admin, 'polls.close.any')).toBe(false)
	})

	it('never lets a guest write, moderate, manage or use non-guest plugin nodes', () => {
		const model = compileModel(
			[role('guest', 0, [], [grant('*', true), grant('thread.create', true)])],
			nodes,
		)
		expect(resolvePermission(model, GUEST, 'thread.create').value).toBe(true)
		expect(can(model, GUEST, 'thread.create')).toBe(false)
		expect(can(model, GUEST, 'category.manage')).toBe(false)
		expect(can(model, GUEST, 'roles.manage')).toBe(false)
		expect(can(model, GUEST, 'thread.moderate')).toBe(false)
		expect(can(model, GUEST, 'thread.edit.own')).toBe(false)
		expect(can(model, GUEST, 'messages.contact-anyone')).toBe(false)
		expect(can(model, GUEST, 'public.feature')).toBe(true)
	})
})

describe('resolution', () => {
	it('expands inheritance strongest first, ignoring unknown parents, implied parents and cycles', () => {
		const model = compileModel(
			[
				role('veteran', 200, ['member', 'nobody']),
				role('loop-a', 300, ['loop-b']),
				role('loop-b', 301, ['loop-a']),
			],
			nodes,
		)
		expect(expandRoles(model, ['veteran']).map((r) => r.id)).toEqual(['veteran'])
		expect(expandRoles(model, ['member', 'veteran']).map((r) => r.id)).toEqual([
			'veteran',
			'member',
		])
		expect(expandRoles(model, ['loop-a']).map((r) => r.id)).toEqual(['loop-b', 'loop-a'])
		expect(expandRoles(model, ['admin']).map((r) => r.id)).toEqual(['admin', 'moderator'])
	})

	it('applies 4-tier scope-before-role resolution without built-in default short-circuiting', () => {
		const model = compileModel(
			[
				role('guest', 0, [], [grant('category.view', false, 'members-only')]),
				role(
					'member',
					100,
					[],
					[grant('category.view', false, 'vip-room'), grant('thread.create', false, 'announce')],
				),
				role('admin', 1000, ['moderator'], [grant('thread.create', true, 'announce')]),
				role(
					'vip',
					200,
					[],
					[
						grant('category.view', true, 'vip-room'),
						// Global allow on VIP must NOT pierce a category deny on `member`.
						grant('thread.create', true, null),
					],
				),
			],
			nodes,
		)
		// `guest` deny does not block `member`.
		expect(can(model, GUEST, 'category.view', { categoryId: 'members-only' })).toBe(false)
		expect(can(model, member, 'category.view', { categoryId: 'members-only' })).toBe(true)

		// `member` category deny blocks both `member` and `moderator` unless allowed, while `vip`
		// sees `vip-room` EVEN when also holding `moderator` (because moderator has no deny there).
		expect(can(model, member, 'category.view', { categoryId: 'vip-room' })).toBe(false)
		expect(can(model, moderator, 'category.view', { categoryId: 'vip-room' })).toBe(false)
		const modVip: Principal = { userId: 'u-mv', roles: ['member', 'vip', 'moderator'] }
		expect(can(model, modVip, 'category.view', { categoryId: 'vip-room' })).toBe(true)

		// Global allow on `vip` does NOT override category deny on `member` in `announce`.
		const vip: Principal = { userId: 'u-v', roles: ['member', 'vip'] }
		expect(can(model, vip, 'thread.create', { categoryId: 'announce' })).toBe(false)
		expect(can(model, admin, 'thread.create', { categoryId: 'announce' })).toBe(true)
	})

	it('supports restrictive roles below member weight without outranking member', () => {
		const model = compileModel([role('restricted', 50, [], [grant('post.create', false)])], nodes)
		const restricted: Principal = { userId: 'u-r', roles: ['member', 'restricted'] }
		expect(can(model, restricted, 'post.create')).toBe(false)
		expect(outranks(model, restricted, member)).toBe(false)
		expect(outranks(model, member, restricted)).toBe(false)
	})

	it('supports category-scoped roles without granting global access or global outrank', () => {
		const model = compileModel([role('helper', 300, [], [grant('polls.close.any', true)])], nodes)
		const alice: Principal = {
			userId: 'u-a',
			roles: ['member'],
			scopedRoles: [
				{ roleId: 'moderator', categoryId: 'tech' },
				{ roleId: 'helper', categoryId: 'art' },
			],
		}
		expect(can(model, alice, 'thread.moderate', { categoryId: 'tech' })).toBe(true)
		expect(can(model, alice, 'thread.moderate', { categoryId: 'art' })).toBe(false)
		expect(can(model, alice, 'thread.moderate')).toBe(false)
		expect(can(model, alice, 'polls.close.any', { categoryId: 'art' })).toBe(true)
		expect(can(model, alice, 'polls.close.any', { categoryId: 'tech' })).toBe(false)
		expect(outranks(model, alice, member)).toBe(false)
	})

	it('lets child override same-weight parent, and lets sibling deny win at equal weight', () => {
		const model = compileModel(
			[
				role('base-mod', 300, [], [grant('thread.moderate', true)]),
				role('junior-mod', 300, ['base-mod'], [grant('thread.moderate', false)]),
				role('allow-sib', 300, [], [grant('post.react', true)]),
				role('deny-sib', 300, [], [grant('post.react', false)]),
			],
			nodes,
		)
		const junior: Principal = { userId: 'u-j', roles: ['member', 'junior-mod'] }
		expect(resolvePermission(model, junior, 'thread.moderate').value).toBe(false)

		const conflicted: Principal = { userId: 'u-c', roles: ['member', 'allow-sib', 'deny-sib'] }
		expect(resolvePermission(model, conflicted, 'post.react').value).toBe(false)
	})

	it('lets account direct grants override every role and skips expired grants', () => {
		const now = Date.parse('2026-06-01T00:00:00Z')
		const model = compileModel([role('member', 100, [], [grant('thread.create', false)])], nodes)
		const pardoned: Principal = { ...member, grants: [grant('thread.create', true)] }
		expect(resolvePermission(model, pardoned, 'thread.create')).toEqual({
			value: true,
			source: { kind: 'user', pattern: 'thread.create', categoryId: null },
		})

		const timed: Principal = {
			...member,
			grants: [
				{ ...grant('thread.moderate', true), expiresAt: '2026-05-31T00:00:00Z' },
				{ ...grant('post.react', false), expiresAt: '2026-06-02T00:00:00Z' },
			],
		}
		expect(resolvePermission(plain, timed, 'thread.moderate', { now }).value).toBe(false)
		expect(resolvePermission(plain, timed, 'post.react', { now }).value).toBe(false)
	})

	it('ignores category grants on non-contextual nodes and matches exact before wildcard', () => {
		const model = compileModel(
			[
				role('admin', 1000, ['moderator'], [grant('user.edit.any', false, 'staff-room')]),
				role('helper', 300, [], [grant('thread.*', true), grant('thread.moderate', false)]),
				role('jailer', 400, [], [grant('*', false, 'jail'), grant('category.view', true)]),
			],
			nodes,
		)
		expect(
			resolvePermission(model, admin, 'user.edit.any', { categoryId: 'staff-room' }).value,
		).toBe(true)
		const helper: Principal = { userId: 'u-h', roles: ['member', 'helper'] }
		expect(resolvePermission(model, helper, 'thread.edit.any').value).toBe(true)
		expect(resolvePermission(model, helper, 'thread.moderate').value).toBe(false)
		expect(resolvePermission(model, helper, 'post.edit.any').value).toBe(false)
		const jailer: Principal = { userId: 'u-j', roles: ['member', 'jailer'] }
		expect(resolvePermission(model, jailer, 'category.view', { categoryId: 'jail' }).value).toBe(
			false,
		)
		expect(resolvePermission(model, jailer, 'category.view').value).toBe(true)
	})

	it('collects full evaluation trace when trace is true', () => {
		const model = compileModel(
			[
				role('member', 100, [], [grant('thread.create', false, 'announce')]),
				role('vip', 200, [], [grant('thread.create', true)]),
			],
			nodes,
		)
		const user: Principal = {
			userId: 'u-t',
			roles: ['member', 'vip'],
			grants: [grant('thread.create', true, 'announce')],
		}
		const res = resolvePermission(model, user, 'thread.create', {
			categoryId: 'announce',
			trace: true,
		})
		expect(res.value).toBe(true)
		expect(res.trace).toEqual([
			{
				tier: 'user',
				pattern: 'thread.create',
				categoryId: 'announce',
				value: true,
				decided: true,
			},
			{
				tier: 'category-base',
				roleId: 'member',
				pattern: 'thread.create',
				categoryId: 'announce',
				value: false,
				decided: false,
			},
			{
				tier: 'global-role',
				roleId: 'vip',
				pattern: 'thread.create',
				categoryId: null,
				value: true,
				decided: false,
			},
			{
				tier: 'default',
				roleId: 'member',
				categoryId: null,
				value: true,
				decided: false,
			},
		])
	})

	it('ranks principals strictly by global roles, ignoring scoped roles', () => {
		const model = compileModel([role('veteran', 200, [])], nodes)
		expect(outranks(model, moderator, member)).toBe(true)
		expect(outranks(model, moderator, moderator)).toBe(false)
		expect(outranks(model, { userId: 'v', roles: ['member', 'veteran'] }, member)).toBe(true)
		expect(
			outranks(
				model,
				{ userId: 's', roles: ['member'], scopedRoles: [{ roleId: 'moderator', categoryId: 'c' }] },
				member,
			),
		).toBe(false)
	})

	it('validates patterns', () => {
		expect(patternsOf('a.b.c')).toEqual(['a.b.c', 'a.b.*', 'a.*', '*'])
		expect(isPermissionPattern('*')).toBe(true)
		expect(isPermissionPattern('thread.*')).toBe(true)
		expect(isPermissionPattern('thread.edit.own')).toBe(true)
		expect(isPermissionPattern('thread.*.own')).toBe(false)
		expect(isPermissionPattern('Thread')).toBe(false)
		expect(isPermissionPattern('.*')).toBe(false)
	})
})

const allow: PermissionPolicy = () => 'allow'
const deny: PermissionPolicy = () => 'deny'
const abstain: PermissionPolicy = () => 'abstain'
const broken: PermissionPolicy = () => {
	throw new Error('boom')
}

describe('evaluatePolicies', () => {
	const request = {
		principal: member,
		action: 'thread.create',
		resource: {},
		has: () => true,
	} as const

	it('denies when nobody has an opinion', () => {
		expect(evaluatePolicies([], request)).toBe(false)
		expect(evaluatePolicies([abstain], request)).toBe(false)
	})

	it('lets any deny override an allow regardless of order', () => {
		expect(evaluatePolicies([allow, abstain], request)).toBe(true)
		expect(evaluatePolicies([allow, deny], request)).toBe(false)
		expect(evaluatePolicies([deny, allow], request)).toBe(false)
	})

	it('treats a throwing policy as a deny', () => {
		expect(evaluatePolicies([allow, broken], request)).toBe(false)
	})
})
