import type { I18n, MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { pickLocalizedFields, type BuiltInRole, type RoleDto } from '@pluxum/domain'

/** What each built-in role is called in the interface. */
const BUILT_IN_LABELS: Readonly<Record<BuiltInRole, MessageDescriptor>> = {
	guest: msg`游客`,
	member: msg`成员`,
	moderator: msg`版主`,
	admin: msg`管理员`,
}

/** The names the forum gives the built-in roles until an operator renames them. */
const BUILT_IN_NAMES: Readonly<Record<BuiltInRole, string>> = {
	guest: '游客',
	member: '成员',
	moderator: '版主',
	admin: '管理员',
}

function isBuiltIn(id: string): id is BuiltInRole {
	return Object.hasOwn(BUILT_IN_NAMES, id)
}

/**
 * A role's name in the visitor's language:
 * 1. Explicit `role.i18n` translation for the current locale (or its non-default fallback);
 * 2. Built-in role label when it still keeps its default name;
 * 3. Operator-supplied `role.name` (or `roleId`).
 */
export function roleLabel(i18n: I18n, roleId: string, roles: readonly RoleDto[]): string {
	const role = roles.find((candidate) => candidate.id === roleId)
	if (role?.i18n !== undefined) {
		const projected = pickLocalizedFields(
			{ name: role.name, description: '' },
			role.i18n,
			i18n.locale,
		)
		if (projected.name !== role.name) return projected.name
	}
	if (isBuiltIn(roleId) && (role === undefined || role.name === BUILT_IN_NAMES[roleId])) {
		return i18n._(BUILT_IN_LABELS[roleId])
	}
	return role?.name ?? roleId
}

/** The roles of `roleIds` that show as badges, strongest first. */
export function badgeRoles(roleIds: readonly string[], roles: readonly RoleDto[]): RoleDto[] {
	return roles.filter((role) => role.badge && roleIds.includes(role.id))
}
