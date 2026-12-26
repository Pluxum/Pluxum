// Shared logic of the /admin pages: sending changes, previewing what a grant would do, and the
// words for where a decision came from. Pages load their data in route loaders; changes go from
// the browser to the forum API (same origin), after which the loaders run again.

import type { I18n } from '@lingui/core'
import { msg, t as tm } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import {
	compileModel,
	GUEST,
	isBuiltInRole,
	isNodeGuestEligible,
	pickLocalizedFields,
	resolvePermission,
	type AdminRolesDto,
	type AdminViewerDto,
	type PermissionModel,
	type PermissionResolution,
	type PermissionSource,
	type PermissionTraceStep,
	type Principal,
} from '@pluxum/domain'
import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useRevalidator, useRouteLoaderData } from 'react-router'

import type { loader as rootLoader } from '../root'
import { apiErrorTextOfBody } from '@pluxum/ui'
import { roleLabel } from './roles'

/** `guest` is everyone and `member` every account; neither is assigned to anyone. */
export const IMPLIED_ROLES: ReadonlySet<string> = new Set(['guest', 'member'])

/** Denying one of these to the built-in admin role would lock the forum's own operators out. */
export const ADMIN_PROTECTED_NODES: ReadonlySet<string> = new Set([
	'*',
	'admin.access',
	'admin.*',
	'roles.manage',
	'roles.*',
	'category.view',
	'category.*',
])

export type ChangeResult =
	| Readonly<{ ok: true; value: unknown }>
	| Readonly<{ ok: false; error: string; params: Readonly<Record<string, unknown>> }>

type Method = 'POST' | 'PUT' | 'PATCH' | 'DELETE'

/** What a refusal says it is about, such as the role and node of one change among many. */
function errorParamsOf(answer: unknown): Readonly<Record<string, unknown>> {
	if (typeof answer !== 'object' || answer === null || !('error' in answer)) return {}
	const { error } = answer
	if (typeof error !== 'object' || error === null || !('params' in error)) return {}
	const { params } = error
	return typeof params === 'object' && params !== null ? { ...params } : {}
}

/**
 * Sends one change to the forum API and reloads the page's data when it went through. `key`
 * names the control that started it, so only that one spins. A `Blob` body is sent as it is.
 * `leave` runs before the reload, for a change that removes the page it was made on.
 */
export function useAdminChange() {
	const { t, i18n } = useLingui()
	const revalidator = useRevalidator()
	const queryClient = useQueryClient()
	const [pending, setPending] = useState<string | null>(null)
	const [error, setError] = useState<string | undefined>(undefined)

	const send = async (
		key: string,
		method: Method,
		path: string,
		body?: unknown,
		leave?: () => void | Promise<void>,
	): Promise<ChangeResult> => {
		setPending(key)
		setError(undefined)
		const failed = t`操作没有成功，请稍后再试`
		try {
			const raw = body instanceof Blob
			const response = await fetch(`/api/forum${path}`, {
				method,
				headers: {
					accept: 'application/json',
					...(body === undefined || raw ? {} : { 'content-type': 'application/json' }),
				},
				...(body === undefined ? {} : { body: raw ? body : JSON.stringify(body) }),
			})
			const answer: unknown =
				response.status === 204 ? null : await response.json().catch(() => null)
			if (!response.ok) {
				const message = apiErrorTextOfBody(i18n, answer) ?? failed
				setError(message)
				return { ok: false, error: message, params: errorParamsOf(answer) }
			}
			await leave?.()
			await queryClient.invalidateQueries({ queryKey: ['admin'] })
			await revalidator.revalidate()
			return { ok: true, value: answer }
		} catch {
			setError(failed)
			return { ok: false, error: failed, params: {} }
		} finally {
			setPending(null)
		}
	}

	/** For confirmation dialogs, which show a thrown error. */
	const sendOrThrow = async (
		key: string,
		method: Method,
		path: string,
		body?: unknown,
		leave?: () => void | Promise<void>,
	) => {
		const result = await send(key, method, path, body, leave)
		if (!result.ok) throw new Error(result.error)
	}

	return { send, sendOrThrow, pending, error, clearError: () => setError(undefined) }
}

/** Names a role in the visitor's language, from the roles every page already carries. */
export function useRoleName(): (roleId: string) => string {
	const { i18n } = useLingui()
	const roleList = useRouteLoaderData<typeof rootLoader>('root')?.meta?.roleList ?? []
	return (roleId) => roleLabel(i18n, roleId, roleList)
}

/** Role and category name lookups for admin permission views. */
export function useAdminNames(view: Pick<AdminRolesDto, 'categories'>): Names {
	const { i18n } = useLingui()
	const role = useRoleName()
	return {
		role,
		category: (id) => {
			const item = view.categories.find((entry) => entry.id === id)
			if (item === undefined) return id
			return pickLocalizedFields({ name: item.name, description: '' }, item.i18n, i18n.locale).name
		},
	}
}

// ── Grant drafts ─────────────────────────────────────────────────────────────────────────────

export type GrantDraftItem = Readonly<{
	roleId: string
	node: string
	categoryId: string | null
	/** null removes the grant. */
	value: boolean | null
}>

/** Unsaved role grants, keyed by role, scope and node. */
export type GrantDraft = ReadonlyMap<string, GrantDraftItem>

const grantKey = (roleId: string, node: string, categoryId: string | null) =>
	`${roleId}|${categoryId ?? ''}|${node}`

export function storedGrant(
	view: AdminRolesDto,
	roleId: string,
	node: string,
	categoryId: string | null,
): boolean | null {
	const role = view.roles.find((candidate) => candidate.id === roleId)
	const grant = role?.grants.find(
		(candidate) => candidate.node === node && candidate.categoryId === categoryId,
	)
	return grant?.value ?? null
}

/** The grant as it would be after saving. */
export function draftedGrant(
	view: AdminRolesDto,
	draft: GrantDraft,
	roleId: string,
	node: string,
	categoryId: string | null,
): boolean | null {
	const item = draft.get(grantKey(roleId, node, categoryId))
	return item === undefined ? storedGrant(view, roleId, node, categoryId) : item.value
}

/** Adds a change to the draft; setting a grant back to what is stored drops it again. */
export function stageGrant(
	view: AdminRolesDto,
	draft: Map<string, GrantDraftItem>,
	change: GrantDraftItem,
): Map<string, GrantDraftItem> {
	const { roleId, node, categoryId, value } = change
	const key = grantKey(roleId, node, categoryId)
	if (value === storedGrant(view, roleId, node, categoryId)) draft.delete(key)
	else draft.set(key, change)
	return draft
}

/** Whether the viewer may change a grant that is now `stored` to `value`. */
export function mayGrant(
	viewer: AdminViewerDto,
	node: string,
	categoryId: string | null,
	value: boolean | null,
	stored: boolean | null,
): boolean {
	if (viewer.admin || value === false) return true
	// Lifting a denial gives as much as allowing does.
	if (value === null && stored !== false) return true
	return viewer.held[categoryId ?? '']?.includes(node) ?? false
}

/** Whether the viewer may set this in a role; putting it back to what is stored always works. */
export function mayStage(view: AdminRolesDto, change: GrantDraftItem): boolean {
	const { roleId, node, categoryId, value } = change
	const stored = storedGrant(view, roleId, node, categoryId)
	return (
		value === stored ||
		(view.viewer.editable.includes(roleId) &&
			mayGrant(view.viewer, node, categoryId, value, stored))
	)
}

/** The body of `POST /admin/roles/grants`. */
export function draftBody(draft: GrantDraft) {
	return [...draft.values()].map(({ roleId, node, categoryId, value }) => ({
		roleId,
		change: { node, categoryId, value },
	}))
}

// ── Preview ──────────────────────────────────────────────────────────────────────────────────

/** The permission model the server has, with the unsaved draft applied. */
export function compileAdminModel(view: AdminRolesDto, draft?: GrantDraft): PermissionModel {
	const roles = view.roles.map((role) => {
		const grants = new Map(
			role.grants.map((grant) => [`${grant.categoryId ?? ''}|${grant.node}`, grant]),
		)
		for (const item of draft?.values() ?? []) {
			if (item.roleId !== role.id) continue
			const key = `${item.categoryId ?? ''}|${item.node}`
			if (item.value === null) grants.delete(key)
			else {
				const { node, categoryId, value } = item
				grants.set(key, { node, categoryId, value, expiresAt: null })
			}
		}
		return {
			id: role.id,
			weight: role.weight,
			parents: role.parents,
			grants: [...grants.values()],
		}
	})
	const nodes = view.groups.flatMap((group) =>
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

/** What a member holding just this role would get (policies such as bans not included). */
export function previewRole(
	model: PermissionModel,
	roleId: string,
	node: string,
	categoryId: string | null,
): PermissionResolution {
	if (roleId === 'guest' && !isNodeGuestEligible(model.nodes.get(node))) {
		return { value: false, source: null }
	}
	const principal: Principal =
		roleId === 'guest'
			? GUEST
			: { userId: '__preview__', roles: roleId === 'member' ? ['member'] : ['member', roleId] }
	return resolvePermission(model, principal, node, { categoryId })
}

// ── Words ────────────────────────────────────────────────────────────────────────────────────

export type Names = Readonly<{
	role: (roleId: string) => string
	category: (categoryId: string) => string
}>

export function scopeName(i18n: I18n, categoryId: string | null, names: Names): string {
	return categoryId === null ? tm(i18n)`全站` : names.category(categoryId)
}

/** Which grant decided, in words. */
export function sourceText(i18n: I18n, source: PermissionSource | null, names: Names): string {
	if (source === null) return tm(i18n)`没有授予`
	if (source.kind === 'default') {
		const role = names.role(source.roleId)
		return tm(i18n)`${role}的默认权限`
	}
	const scope = scopeName(i18n, source.categoryId, names)
	// A wildcard is something an operator typed; an exact node is the row itself, not repeated.
	const pattern = source.pattern.endsWith('*') ? source.pattern : null
	if (source.kind === 'user') {
		return pattern === null
			? tm(i18n)`账号授权（${scope}）`
			: tm(i18n)`账号授权（${scope}，${pattern}）`
	}
	const role = names.role(source.roleId)
	return pattern === null
		? tm(i18n)`${role}的授权（${scope}）`
		: tm(i18n)`${role}的授权（${scope}，${pattern}）`
}

const TIER_NAMES = {
	user: msg`账号授权`,
	'category-role': msg`版块内的角色`,
	'category-base': msg`版块内的基础身份`,
	'global-role': msg`全站角色`,
	'global-base': msg`全站基础身份`,
	default: msg`默认值`,
} as const

export function tierName(i18n: I18n, step: PermissionTraceStep): string {
	if (step.tier === 'category-role' && step.scoped === true) return tm(i18n)`分区角色`
	return i18n._(TIER_NAMES[step.tier])
}

// ── Expiry ───────────────────────────────────────────────────────────────────────────────────

/** How long something lasts: for good, a number of days from now, or until a set time. */
export type Expiry = Readonly<{ mode: '0' | '1' | '7' | '30' | '90' | 'custom'; at: string }>

export const NO_EXPIRY: Expiry = { mode: '0', at: '' }

const DAY_MS = 86_400_000

/** The ISO time to send, null for good, or undefined when the custom time is not in the future. */
export function expiryIso(expiry: Expiry): string | null | undefined {
	if (expiry.mode === '0') return null
	if (expiry.mode !== 'custom') {
		return new Date(Date.now() + Number(expiry.mode) * DAY_MS).toISOString()
	}
	const time = new Date(expiry.at).getTime()
	return Number.isFinite(time) && time > Date.now() ? new Date(time).toISOString() : undefined
}

const pad = (value: number) => String(value).padStart(2, '0')

/** The picker's state for a stored expiry (browser-local time). */
export function expiryOf(iso: string | null): Expiry {
	if (iso === null) return NO_EXPIRY
	const date = new Date(iso)
	const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
	return { mode: 'custom', at: `${day}T${pad(date.getHours())}:${pad(date.getMinutes())}` }
}
