import { describe, expect, it } from 'vitest'
import {
	compileModel,
	CORE_PERMISSION_NODES,
	corePermissionPolicy,
	evaluatePolicies,
	expandRoles,
	GUEST,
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
})

describe('resolution', () => {
	it('expands inheritance strongest first, ignoring unknown parents and cycles', () => {
		const model = compileModel(
			[
				role('veteran', 200, ['member', 'nobody']),
				role('loop-a', 300, ['loop-b']),
				role('loop-b', 301, ['loop-a']),
			],
			nodes,
		)
		expect(expandRoles(model, ['veteran']).map((r) => r.id)).toEqual(['veteran', 'member', 'guest'])
		expect(expandRoles(model, ['loop-a']).map((r) => r.id)).toEqual(['loop-b', 'loop-a'])
		expect(expandRoles(model, ['admin']).map((r) => r.id)).toEqual([
			'admin',
			'moderator',
			'member',
			'guest',
		])
	})

	it('lets a stronger layer win over a weaker one, and the account over every role', () => {
		const model = compileModel(
			[role('member', 0, [], [grant('thread.create', false)]), role('veteran', 200, ['member'])],
			nodes,
		)
		expect(resolvePermission(model, member, 'thread.create').value).toBe(false)
		// The moderator layer has no stored opinion but its default holds it.
		expect(resolvePermission(model, moderator, 'thread.create')).toEqual({
			value: true,
			source: { kind: 'default', roleId: 'moderator' },
		})
		const veteran: Principal = { userId: 'u-v', roles: ['member', 'veteran'] }
		expect(resolvePermission(model, veteran, 'thread.create').value).toBe(false)
		const pardoned: Principal = { ...member, grants: [grant('thread.create', true)] }
		expect(resolvePermission(model, pardoned, 'thread.create').source).toEqual({
			kind: 'user',
			pattern: 'thread.create',
			categoryId: null,
		})
	})

	it('prefers a category grant to a global one within a layer, for contextual nodes only', () => {
		const model = compileModel(
			[
				role('guest', 0, [], [grant('category.view', false, 'staff-room')]),
				role('member', 0, [], [grant('category.view', false, 'staff-room')]),
				role('admin', 0, [], [grant('user.edit.any', false, 'staff-room')]),
			],
			nodes,
		)
		const inRoom = { categoryId: 'staff-room' }
		expect(resolvePermission(model, GUEST, 'category.view', inRoom).value).toBe(false)
		expect(resolvePermission(model, member, 'category.view', inRoom).value).toBe(false)
		expect(resolvePermission(model, member, 'category.view').value).toBe(true)
		expect(resolvePermission(model, moderator, 'category.view', inRoom).value).toBe(true)
		expect(can(model, member, 'thread.view', inRoom)).toBe(false)
		// Hidden means nothing else happens there either.
		expect(can(model, member, 'post.create', inRoom)).toBe(false)
		// `user.edit.any` is not contextual: the category grant is never read.
		expect(resolvePermission(model, admin, 'user.edit.any', inRoom).value).toBe(true)
	})

	it('matches wildcards after the exact node, and context before specificity', () => {
		const model = compileModel(
			[
				role('helper', 300, ['member'], [grant('thread.*', true), grant('thread.moderate', false)]),
				role('jailer', 400, ['member'], [grant('*', false, 'jail'), grant('category.view', true)]),
			],
			nodes,
		)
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

	it('skips expired account grants', () => {
		const now = Date.parse('2026-06-01T00:00:00Z')
		const principal: Principal = {
			...member,
			grants: [
				{ ...grant('thread.moderate', true), expiresAt: '2026-05-31T00:00:00Z' },
				{ ...grant('post.react', false), expiresAt: '2026-06-02T00:00:00Z' },
			],
		}
		expect(resolvePermission(plain, principal, 'thread.moderate', { now }).value).toBe(false)
		expect(resolvePermission(plain, principal, 'post.react', { now }).value).toBe(false)
	})

	it('never lets a guest write, whatever a grant says', () => {
		const model = compileModel([role('guest', 0, [], [grant('thread.create', true)])], nodes)
		expect(resolvePermission(model, GUEST, 'thread.create').value).toBe(true)
		expect(can(model, GUEST, 'thread.create')).toBe(false)
	})

	it('ranks principals by their strongest role', () => {
		const model = compileModel([role('veteran', 200, ['member'])], nodes)
		expect(outranks(model, moderator, member)).toBe(true)
		expect(outranks(model, moderator, moderator)).toBe(false)
		expect(outranks(model, { userId: 'v', roles: ['member', 'veteran'] }, member)).toBe(true)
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
