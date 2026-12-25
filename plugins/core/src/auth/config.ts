import { SECONDARY_LOCALES } from '@pluxum/domain'
import { z } from 'zod'

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/** A bare origin (`scheme://host[:port]`), HTTPS unless it is plain HTTP for development. */
function isOrigin(value: string): boolean {
	try {
		const url = new URL(value)
		return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === value
	} catch {
		return false
	}
}

/** HTTPS issuer without credentials, query or fragment; plain HTTP only on loopback (tests, mocks). */
function isIssuer(value: string): boolean {
	try {
		const url = new URL(value)
		if (url.username || url.password || url.search || url.hash) return false
		return (
			url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))
		)
	} catch {
		return false
	}
}

const seconds = (fallback: number, meta: { title: string; description: string }) =>
	z
		.number()
		.int()
		.min(60)
		.default(fallback)
		.meta({ ...meta, 'x-ui': { step: 3600 } })

const OidcSchema = z
	.object({
		issuer: z
			.string()
			.refine(isIssuer, 'issuer must be an https:// URL (http:// only on loopback)')
			.meta({
				title: 'Issuer',
				// The client secret is sent there, so moving it asks for the secret again.
				'x-ui': { placeholder: 'https://auth.example.com', secretTarget: 'oidc-client-secret' },
			}),
		clientId: z.string().min(1).max(255).meta({ title: 'Client ID' }),
		scopes: z
			.array(z.string().regex(/^[\x21\x23-\x5B\x5D-\x7E]+$/))
			.refine((scopes) => scopes.includes('openid'), 'scopes must include "openid"')
			.default(['openid', 'profile', 'email'])
			.meta({
				title: 'Scopes',
				description: '必须包含 openid',
				'x-ui': { itemLabel: 'Scope', addLabel: '添加 scope' },
			}),
		/** What the sign-in page's provider button says; empty keeps the translated default. */
		buttonLabel: z.string().trim().max(40).default('').meta({
			title: '登录按钮文字',
			description: '留空用默认文字',
		}),
		buttonLabelI18n: z
			.object(
				Object.fromEntries(
					SECONDARY_LOCALES.map((locale) => [
						locale.id,
						z.string().trim().max(40).default('').meta({ title: locale.label }),
					]),
				),
			)
			.prefault({})
			.meta({
				title: '登录按钮多语言文字',
				description: '留空使用默认文字',
				'x-ui': { widget: 'locale-group' },
			}),
		/** After a local logout, also end the provider's own session (RP-initiated logout). */
		providerLogout: z.boolean().default(false).meta({
			title: '同时退出身份提供商',
			description: '本地退出后同步结束 OIDC 端会话（需提供方支持 RP-Initiated Logout）',
		}),
	})
	.meta({
		title: 'OpenID Connect',
	})

const SessionSchema = z
	.object({
		/** Named connection of Redis that holds sessions. */
		connectionId: z.string().min(1).default('session').meta({
			title: 'Redis 连接',
			description: '需在 REDIS_CONNECTIONS 中声明',
		}),
		/** A session ends after this long without a request. */
		idleTtlSeconds: seconds(7 * 24 * 3600, {
			title: '空闲过期（秒）',
			description: '默认 7 天',
		}),
		/** A session ends this long after login no matter how active it is. */
		absoluteTtlSeconds: seconds(30 * 24 * 3600, {
			title: '最长有效期（秒）',
			description: '默认 30 天，不短于空闲过期',
		}),
	})
	.refine((session) => session.idleTtlSeconds <= session.absoluteTtlSeconds, {
		message: 'idleTtlSeconds must not exceed absoluteTtlSeconds',
	})

export const ForumAuthConfig = z.object({
	/**
	 * Origin of the forum frontend as browsers see it. The OIDC callback, the session cookie and the
	 * cross-site request check are all bound to it; it is never derived from request headers.
	 * Login stays unavailable until this and `oidc` are set.
	 */
	publicOrigin: z
		.string()
		.refine(isOrigin, 'publicOrigin must be an origin like https://forum.test')
		.optional()
		.meta({
			title: '论坛公开地址',
			'x-ui': { placeholder: 'https://forum.example.com' },
		}),
	/** OpenID Connect identity provider. */
	oidc: OidcSchema.optional(),
	/**
	 * Declares the input only: the admin form stores what is typed as this plugin's secret of the
	 * same name. Without that secret the client authenticates with PKCE alone.
	 */
	'oidc-client-secret': z
		.string()
		.optional()
		.meta({
			title: 'OIDC Client Secret',
			description: '公开客户端留空，仅用 PKCE',
			'x-ui': { widget: 'password' },
		}),
	session: SessionSchema.prefault({}).meta({ title: '会话' }),
	/**
	 * Hex SHA-256 of the token that unlocks test logins (`testLogin`), which open a session for a
	 * throwaway `pluxum-test:` account without the provider. Unset, test login is off. Only the hash
	 * is configuration, so reading the config never hands out the token.
	 */
	testLoginTokenSha256: z
		.string()
		.regex(/^[0-9a-f]{64}$/, 'testLoginTokenSha256 must be hex SHA-256')
		.optional()
		.meta({
			title: '测试登录令牌（SHA-256）',
			description: '仅存 SHA-256；留空关闭 /auth/test-login',
		}),
	/** Provider subjects (`sub`) that receive the admin role when they log in. */
	adminSubjects: z
		.array(z.string().trim().min(1).max(255))
		.default([])
		.meta({
			title: '管理员',
			description: 'OIDC 用户标识（sub），登录即授管理员',
			'x-ui': { itemLabel: '用户 sub', addLabel: '添加管理员' },
		}),
})

export type ForumAuthConfig = z.infer<typeof ForumAuthConfig>
