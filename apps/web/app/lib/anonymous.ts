import type { UserDto } from '@pluxum/domain'

/** Whether `user` is an anonymous per-thread alias from `@pluxum/anonymous`. */
export function isAnonymousUser(user: Pick<UserDto, 'handle' | 'ext'>): boolean {
	const value = user.ext?.['forum-anonymous']
	if (
		typeof value === 'object' &&
		value !== null &&
		'anonymous' in value &&
		value.anonymous === true
	) {
		return true
	}
	return /^anon-\d+$/.test(user.handle)
}
