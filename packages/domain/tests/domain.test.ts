import { describe, expect, it } from 'vitest'
import {
	defaultRolePolicy,
	deriveHandleBase,
	evaluatePolicies,
	GUEST,
	LIMITS,
	parseThreadRef,
	parseUserRef,
	tagsIn,
	hideSpoilersInHtml,
	hideSpoilersInSource,
	validateHandle,
	validateSearchQuery,
	validateThreadTitle,
	type ForumAction,
	type ForumResource,
	type PermissionPolicy,
	type Principal,
} from '@pluxum/domain'

const member: Principal = { userId: 'u-member', roles: ['member'] }
const moderator: Principal = { userId: 'u-mod', roles: ['member', 'moderator'] }
const admin: Principal = { userId: 'u-admin', roles: ['admin'] }

const can = (principal: Principal, action: ForumAction, resource: ForumResource = {}) =>
	evaluatePolicies([defaultRolePolicy], { principal, action, resource })

describe('default role policy', () => {
	it('lets everyone read and only members write', () => {
		expect(can(GUEST, 'thread.view')).toBe(true)
		expect(can(GUEST, 'thread.create')).toBe(false)
		expect(can(GUEST, 'post.create')).toBe(false)
		expect(can(member, 'thread.create')).toBe(true)
		expect(can(member, 'post.create')).toBe(true)
	})

	it('limits edits and deletes to the author or staff', () => {
		expect(can(member, 'post.edit', { authorId: 'u-member' })).toBe(true)
		expect(can(member, 'post.edit', { authorId: 'u-other' })).toBe(false)
		expect(can(member, 'thread.delete', { authorId: 'u-other' })).toBe(false)
		expect(can(moderator, 'post.delete', { authorId: 'u-other' })).toBe(true)
		// A guest never matches an anonymous author.
		expect(can(GUEST, 'post.edit', { authorId: null })).toBe(false)
	})

	it('freezes a locked thread for members but not for staff', () => {
		expect(can(member, 'post.create', { locked: true })).toBe(false)
		expect(can(member, 'post.edit', { authorId: 'u-member', locked: true })).toBe(false)
		expect(can(moderator, 'post.create', { locked: true })).toBe(true)
	})

	it('reserves moderation for staff and category management for admins', () => {
		expect(can(member, 'thread.moderate')).toBe(false)
		expect(can(moderator, 'thread.moderate')).toBe(true)
		expect(can(moderator, 'category.manage')).toBe(false)
		expect(can(admin, 'category.manage')).toBe(true)
		expect(can(member, 'user.edit', { userId: 'u-member' })).toBe(true)
		expect(can(member, 'user.edit', { userId: 'u-other' })).toBe(false)
		expect(can(moderator, 'user.edit', { userId: 'u-other' })).toBe(false)
		expect(can(admin, 'user.edit', { userId: 'u-other' })).toBe(true)
		expect(can(GUEST, 'user.edit', { userId: null })).toBe(false)
	})
})

const allow: PermissionPolicy = () => 'allow'
const deny: PermissionPolicy = () => 'deny'
const abstain: PermissionPolicy = () => 'abstain'
const broken: PermissionPolicy = () => {
	throw new Error('boom')
}

describe('evaluatePolicies', () => {
	const request = { principal: member, action: 'thread.create', resource: {} } as const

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

describe('content rules', () => {
	it('normalizes titles and rejects empty or oversized ones', () => {
		expect(validateThreadTitle('  Hello   world ')).toEqual({ ok: true, value: 'Hello world' })
		expect(validateThreadTitle('   ').ok).toBe(false)
		expect(validateThreadTitle('字'.repeat(LIMITS.threadTitleMax)).ok).toBe(true)
		expect(validateThreadTitle('字'.repeat(LIMITS.threadTitleMax + 1)).ok).toBe(false)
		expect(validateSearchQuery('  乒乓球拍  ')).toEqual({ ok: true, value: '乒乓球拍' })
		expect(validateSearchQuery('   ').ok).toBe(false)
	})

	it('parses thread refs and distinguishes all-digit-prefix UUIDs from thread numbers', () => {
		expect(parseThreadRef('1001')).toEqual({ kind: 'number', number: 1001, slug: '' })
		expect(parseThreadRef('1001-pluxel-hmr')).toEqual({
			kind: 'number',
			number: 1001,
			slug: 'pluxel-hmr',
		})
		// A UUID whose first 8 hex chars are decimal digits must stay a UUID, not thread #12345678.
		expect(parseThreadRef('12345678-e29b-41d4-a716-446655440000')).toEqual({
			kind: 'id',
			id: '12345678-e29b-41d4-a716-446655440000',
		})
		expect(parseThreadRef('0')).toBeNull()
		expect(parseThreadRef('1001-')).toBeNull()
		expect(parseThreadRef('not-a-thread')).toBeNull()
	})

	it('validates and derives user handles and parses user refs', () => {
		expect(validateHandle('Ada_Lovelace')).toEqual({ ok: true, value: 'ada_lovelace' })
		expect(validateHandle('u1')).toEqual({ ok: true, value: 'u1' })
		expect(validateHandle('1ada').ok).toBe(false)
		expect(validateHandle('a').ok).toBe(false)
		expect(validateHandle('ada-').ok).toBe(false)
		expect(deriveHandleBase('Ada Lovelace')).toBe('ada-lovelace')
		expect(deriveHandleBase('12345')).toBe('u-12345')
		expect(deriveHandleBase('纯中文昵称')).toBe('')
		expect(parseUserRef('ada-lovelace')).toEqual({ kind: 'handle', handle: 'ada-lovelace' })
		expect(parseUserRef('3f2b8c1e-9d4a-4c1b-8e2f-0a1b2c3d4e5f')).toEqual({
			kind: 'id',
			id: '3f2b8c1e-9d4a-4c1b-8e2f-0a1b2c3d4e5f',
		})
	})
})

describe('topics', () => {
	it('reads #topics# from bare text and editor links, not headings, code or URLs', () => {
		expect(
			tagsIn(
				[
					'#话题#开头不是标题',
					'今天#天气#不错，[#天气#](/tags/%E5%A4%A9%E6%B0%94) 和 [#Rust#](/tags/Rust)',
					'# 标题 #',
					'`#代码#` 和 https://example.com/a#b#',
					'#3# 楼，#有 空格#，##两个##',
				].join('\n'),
			),
		).toEqual(['话题', '天气', 'Rust'])
		expect(tagsIn('#ＲＵＳＴ# #rust#')).toEqual(['ＲＵＳＴ'])
		expect(tagsIn('#a# #b# #c# #d# #e# #f#')).toHaveLength(5)
	})
})

describe('spoilers in excerpts', () => {
	it('puts a placeholder where a spoiler would show', () => {
		expect(hideSpoilersInSource('他 ||死了|| 吗\n:::剧透 结局\n全灭\n:::\n完 a || b')).toBe(
			'他 ［剧透］ 吗\n［剧透］\n完 a || b',
		)
		expect(
			hideSpoilersInHtml(
				'<p>他 <span class="spoiler">死了</span></p><details class="spoiler"><summary>结局</summary><p>全灭</p></details>',
			),
		).toBe('<p>他 ［剧透］</p><p>［剧透］</p>')
	})
})
