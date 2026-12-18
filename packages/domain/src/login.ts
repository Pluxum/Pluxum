import type { MetaDto } from './dto.ts'

/**
 * Where "登录" goes: the sign-in page when email and password login exists (it also offers the
 * provider), else straight to the identity provider through the API.
 */
export function loginHref(auth: MetaDto['auth'] | null | undefined, returnTo: string): string {
	const query = `returnTo=${encodeURIComponent(returnTo)}`
	return auth?.password === true ? `/login?${query}` : `/api/forum/auth/login?${query}`
}
