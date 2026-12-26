import type { I18n, MessageDescriptor } from '@lingui/core'
import { msg, t } from '@lingui/core/macro'
import { formatDateTime, type TagTone } from '@pluxum/ui'

import {
	formatOidcProviderName,
	isPlainObject,
	type AdminAuditEntry,
	type AdminOpsComponentKey,
} from './admin-p4'

export const ADMIN_COMPONENT_LABELS: Readonly<Record<AdminOpsComponentKey, MessageDescriptor>> = {
	db: msg`数据库`,
	redis: msg`Redis`,
	cache: msg`缓存`,
	storage: msg`存储`,
	jobs: msg`任务队列`,
	workers: msg`Worker 池`,
}

export function adminHealthTone(status: string | undefined): TagTone {
	if (status === 'ok' || status === 'healthy') return 'success'
	if (status === 'degraded' || status === 'warning') return 'warning'
	if (status === 'error' || status === 'down') return 'danger'
	return 'neutral'
}

export type PluginCategory =
	| 'core'
	| 'content'
	| 'social'
	| 'moderation'
	| 'notifications'
	| 'media'
	| 'integrations'

export interface PluginCatalogEntry {
	readonly title: MessageDescriptor
	readonly description: MessageDescriptor
	readonly category: PluginCategory
}

export const PLUGIN_CATEGORY_LABELS: Readonly<Record<PluginCategory, MessageDescriptor>> = {
	core: msg`核心`,
	content: msg`内容`,
	social: msg`社交`,
	moderation: msg`治理`,
	notifications: msg`通知`,
	media: msg`媒体`,
	integrations: msg`集成`,
}

/** Built-in plugin metadata for human-readable names, descriptions, and grouping in /admin/plugins. */
export const PLUGIN_CATALOG: Readonly<Record<string, PluginCatalogEntry>> = {
	'host-ingress': {
		title: msg`入口网关`,
		description: msg`HTTP 入口与路由分发`,
		category: 'core',
	},
	core: {
		title: msg`论坛核心`,
		description: msg`版块、主题、帖子与权限`,
		category: 'core',
	},
	api: {
		title: msg`API 服务`,
		description: msg`对外 HTTP API 与鉴权`,
		category: 'core',
	},
	auth: {
		title: msg`身份认证`,
		description: msg`会话、OIDC 与二次验证`,
		category: 'core',
	},
	accounts: {
		title: msg`本地账号`,
		description: msg`邮箱注册、登录与找回密码`,
		category: 'core',
	},
	cache: {
		title: msg`缓存服务`,
		description: msg`内存 / Redis 缓存`,
		category: 'core',
	},
	markdown: {
		title: msg`Markdown 渲染`,
		description: msg`Markdown 解析与消毒`,
		category: 'content',
	},
	posts: {
		title: msg`帖子增强`,
		description: msg`点赞、采纳、草稿、@提及与已读`,
		category: 'content',
	},
	modes: {
		title: msg`主题模式`,
		description: msg`投票、Wiki、现场帖、定时与树洞`,
		category: 'content',
	},
	tags: {
		title: msg`标签系统`,
		description: msg`标签分类与筛选`,
		category: 'content',
	},
	collections: {
		title: msg`收藏合集`,
		description: msg`主题收藏合集`,
		category: 'content',
	},
	annotations: {
		title: msg`段落批注`,
		description: msg`正文行内批注`,
		category: 'content',
	},
	quotes: {
		title: msg`引用摘录`,
		description: msg`跨帖引用摘录`,
		category: 'content',
	},
	forks: {
		title: msg`分叉主题`,
		description: msg`回复分叉新主题`,
		category: 'content',
	},
	bounty: {
		title: msg`积分悬赏`,
		description: msg`积分悬赏与过期结算`,
		category: 'content',
	},
	weather: {
		title: msg`版块热度`,
		description: msg`版块热度天气`,
		category: 'content',
	},
	search: {
		title: msg`全文搜索`,
		description: msg`全文检索与索引`,
		category: 'content',
	},
	footer: {
		title: msg`页脚信息`,
		description: msg`页脚链接与附注`,
		category: 'content',
	},
	messages: {
		title: msg`私信对话`,
		description: msg`一对一私信`,
		category: 'social',
	},
	follows: {
		title: msg`关注关系`,
		description: msg`成员关注`,
		category: 'social',
	},
	presence: {
		title: msg`在线在场`,
		description: msg`同帖在线人数`,
		category: 'social',
	},
	moderation: {
		title: msg`内容审核`,
		description: msg`举报审核与封禁`,
		category: 'moderation',
	},
	rates: {
		title: msg`速率限制`,
		description: msg`写入频率限制`,
		category: 'moderation',
	},
	trust: {
		title: msg`信任等级`,
		description: msg`信任等级（TL0–TL3）`,
		category: 'moderation',
	},
	notifications: {
		title: msg`站内通知`,
		description: msg`站内通知与未读数`,
		category: 'notifications',
	},
	mail: {
		title: msg`邮件投递`,
		description: msg`SMTP 邮件发送`,
		category: 'notifications',
	},
	digest: {
		title: msg`离开回顾与摘要邮件`,
		description: msg`首页「你离开期间」与摘要邮件`,
		category: 'notifications',
	},
	push: {
		title: msg`桌面推送`,
		description: msg`Web Push 桌面推送`,
		category: 'notifications',
	},
	attachments: {
		title: msg`附件与头像`,
		description: msg`图片文件上传与头像`,
		category: 'media',
	},
	og: {
		title: msg`分享图缓存`,
		description: msg`Open Graph 分享图`,
		category: 'media',
	},
	activitypub: {
		title: msg`联邦互通`,
		description: msg`ActivityPub 联邦互通`,
		category: 'integrations',
	},
	agents: {
		title: msg`AI 与机器人`,
		description: msg`Bot、Webhook 与 AI 辅助`,
		category: 'integrations',
	},
}

export function getPluginMeta(id: string): PluginCatalogEntry | undefined {
	return Object.hasOwn(PLUGIN_CATALOG, id) ? PLUGIN_CATALOG[id] : undefined
}

export function resolvePluginTitle(i18n: I18n, id: string): string {
	const meta = getPluginMeta(id)
	return meta ? i18n._(meta.title) : id
}

export interface AuditActorInfo {
	readonly id: string
	readonly displayName: string
	readonly handle: string
}

export interface AuditActionMeta {
	readonly action: string
	readonly label: MessageDescriptor
	readonly tone: TagTone
}

export const AUDIT_ACTION_CATALOG: readonly AuditActionMeta[] = [
	{ action: 'sudo.grant', label: msg`身份验证通过`, tone: 'success' },
	{ action: 'sudo.denied', label: msg`身份验证失败`, tone: 'danger' },
	{ action: 'plugin.enable', label: msg`启用模块`, tone: 'success' },
	{ action: 'plugin.disable', label: msg`停用模块`, tone: 'warning' },
	{ action: 'plugin.install', label: msg`安装模块`, tone: 'success' },
	{ action: 'plugin.install_failed', label: msg`安装模块失败`, tone: 'danger' },
	{ action: 'plugin.upgrade', label: msg`升级模块`, tone: 'accent' },
	{ action: 'plugin.upgrade_failed', label: msg`升级模块失败`, tone: 'danger' },
	{ action: 'plugin.rollback', label: msg`回滚模块`, tone: 'warning' },
	{ action: 'plugin.uninstall', label: msg`卸载模块`, tone: 'danger' },
	{ action: 'plugin.quarantine', label: msg`自动停用恶意模块`, tone: 'danger' },
	{ action: 'plugin.release', label: msg`恢复误判的模块`, tone: 'success' },
	{ action: 'plugin.auto_disable', label: msg`更改恶意模块自动停用`, tone: 'warning' },
	{ action: 'config.update', label: msg`更新配置`, tone: 'accent' },
	{ action: 'config.update_failed', label: msg`配置更新失败`, tone: 'danger' },
	{ action: 'secret.set', label: msg`设置密钥`, tone: 'warning' },
	{ action: 'secret.delete', label: msg`删除密钥`, tone: 'danger' },
	{ action: 'ops.redis-ping', label: msg`Redis 连通性检查`, tone: 'neutral' },
	{ action: 'ops.search-reindex', label: msg`重建搜索索引`, tone: 'accent' },
	{ action: 'ops.og-cache-clear', label: msg`清空 OG 缓存`, tone: 'warning' },
	{ action: 'ops.mail-test', label: msg`发送测试邮件`, tone: 'neutral' },
	{ action: 'ops.bounty-expire', label: msg`退回过期悬赏`, tone: 'accent' },
	{ action: 'ops.digest-send', label: msg`立即发送摘要邮件`, tone: 'warning' },
	{ action: 'ops.jobs-run-scheduled', label: msg`执行定时任务`, tone: 'accent' },
	{ action: 'ops.recount', label: msg`重算计数`, tone: 'accent' },
]

const AUDIT_ACTION_MAP = new Map<string, AuditActionMeta>(
	AUDIT_ACTION_CATALOG.map((item) => [item.action, item]),
)

export function describeAuditAction(
	i18n: I18n,
	action: string,
): { readonly label: string; readonly tone: TagTone; readonly known: boolean } {
	const meta = AUDIT_ACTION_MAP.get(action)
	if (meta) {
		return { label: i18n._(meta.label), tone: meta.tone, known: true }
	}
	if (action.endsWith('.failed') || action.endsWith('_failed') || action.includes('denied')) {
		return { label: action, tone: 'danger', known: false }
	}
	if (action.includes('delete') || action.includes('uninstall') || action.includes('ban')) {
		return { label: action, tone: 'warning', known: false }
	}
	return { label: action, tone: 'neutral', known: false }
}

export const AUDIT_TARGET_TYPES: ReadonlyArray<{
	readonly value: string
	readonly label: MessageDescriptor
}> = [
	{ value: 'plugin', label: msg`模块` },
	{ value: 'config', label: msg`配置` },
	{ value: 'secret', label: msg`密钥` },
	{ value: 'sudo', label: msg`提权会话` },
	{ value: 'ops', label: msg`运维操作` },
]

const AUDIT_TARGET_LABEL_MAP = new Map<string, MessageDescriptor>(
	AUDIT_TARGET_TYPES.map((item) => [item.value, item.label]),
)

export function targetTypeLabel(i18n: I18n, targetType: string | null): string {
	if (!targetType) return '—'
	const descriptor = AUDIT_TARGET_LABEL_MAP.get(targetType)
	return descriptor ? i18n._(descriptor) : targetType
}

/** Formats epoch seconds, epoch milliseconds, or ISO date string using `timeZone`. */
export function formatAuditTimestamp(
	value: unknown,
	locale: string,
	timeZone: string,
): string | null {
	if (typeof value === 'number' && Number.isFinite(value)) {
		// Reasonable unix range: 2000-01-01 to 2100-01-01 in seconds or milliseconds.
		const ms =
			value >= 1e12 && value < 4.2e12
				? value
				: value >= 9.4e8 && value < 4.2e9
					? value * 1000
					: null
		if (ms === null) return null
		const formatted = formatDateTime(new Date(ms).toISOString(), locale, timeZone)
		return formatted === '' ? null : formatted
	}
	if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value)) {
		const formatted = formatDateTime(value, locale, timeZone)
		return formatted === '' ? null : formatted
	}
	return null
}

function formatMethodLabel(i18n: I18n, method: string): string {
	const lower = method.toLowerCase()
	if (lower === 'oidc') return 'OIDC'
	if (lower === 'password') return t(i18n)`本地密码`
	if (lower === 'passkey') return 'Passkey'
	return formatOidcProviderName(method)
}

function formatStatusLabel(i18n: I18n, status: string): string {
	switch (status) {
		case 'running':
			return t(i18n)`运行中`
		case 'stopped':
			return t(i18n)`已停止`
		case 'failed':
			return t(i18n)`失败`
		case 'missing-deps':
			return t(i18n)`缺依赖`
		case 'registered':
			return t(i18n)`已注册`
		default:
			return status
	}
}

function formatSourceLabel(i18n: I18n, source: string): string {
	if (source === 'builtin') return t(i18n)`内置`
	if (source === 'external') return t(i18n)`外部`
	return source
}

const TIMESTAMP_KEYS = new Set(['authTime', 'expiresAt', 'createdAt', 'updatedAt', 'timestamp'])

const DETAIL_KEY_LABELS: Readonly<Record<string, MessageDescriptor>> = {
	method: msg`验证方式`,
	authTime: msg`认证时间`,
	expiresAt: msg`过期时间`,
	revision: msg`配置版本`,
	status: msg`状态`,
	source: msg`来源`,
	safeMode: msg`安全模式`,
	pluginId: msg`模块`,
	key: msg`密钥名称`,
	encrypted: msg`客户端加密`,
	kid: msg`密钥编号`,
	error: msg`错误信息`,
	reason: msg`原因`,
	version: msg`版本`,
	fromVersion: msg`原版本`,
	toVersion: msg`目标版本`,
	previousVersion: msg`原版本`,
}

export interface AuditDetailPair {
	readonly key: string
	readonly label: string
	readonly value: string
	readonly mono?: boolean
}

export function formatAuditDetailValue(
	key: string,
	value: unknown,
	i18n: I18n,
	timeZone: string,
): { readonly value: string; readonly mono?: boolean } {
	if (value === null || value === undefined) return { value: '—' }
	if (TIMESTAMP_KEYS.has(key)) {
		const ts = formatAuditTimestamp(value, i18n.locale, timeZone)
		if (ts !== null) return { value: ts }
	}
	if (key === 'method' && typeof value === 'string') {
		return { value: formatMethodLabel(i18n, value) }
	}
	if (key === 'status' && typeof value === 'string') {
		return { value: formatStatusLabel(i18n, value) }
	}
	if (key === 'source' && typeof value === 'string') {
		return { value: formatSourceLabel(i18n, value) }
	}
	if (key === 'revision' && typeof value === 'number') {
		return { value: `r${value}`, mono: true }
	}
	if (key === 'pluginId' && typeof value === 'string') {
		const meta = getPluginMeta(value)
		return { value: meta ? `${i18n._(meta.title)} (${value})` : value }
	}
	if (typeof value === 'boolean') {
		return { value: value ? t(i18n)`是` : t(i18n)`否` }
	}
	if (typeof value === 'string') {
		return { value, mono: key === 'kid' || key === 'key' || key === 'version' }
	}
	if (typeof value === 'number') {
		return { value: String(value), mono: true }
	}
	return { value: JSON.stringify(value), mono: true }
}

/** Formats an audit entry's `detail` object as human-readable label/value pairs. */
export function formatAuditDetailPairs(
	entry: AdminAuditEntry,
	i18n: I18n,
	timeZone: string,
): readonly AuditDetailPair[] {
	if (!isPlainObject(entry.detail)) return []
	return Object.entries(entry.detail).map(([key, rawValue]) => {
		const descriptor = Object.hasOwn(DETAIL_KEY_LABELS, key) ? DETAIL_KEY_LABELS[key] : undefined
		const formatted = formatAuditDetailValue(key, rawValue, i18n, timeZone)
		return {
			key,
			label: descriptor ? i18n._(descriptor) : key,
			value: formatted.value,
			mono: formatted.mono,
		}
	})
}

/**
 * A concise natural-language summary for audit table rows and the overview feed, one string per
 * fact; the page sets them apart.
 */
export function formatAuditSummary(entry: AdminAuditEntry, i18n: I18n, timeZone: string): string[] {
	const detail = isPlainObject(entry.detail) ? entry.detail : null

	if (entry.action === 'sudo.grant' && detail) {
		const method =
			typeof detail.method === 'string' ? formatMethodLabel(i18n, detail.method) : undefined
		const expires = formatAuditTimestamp(detail.expiresAt, i18n.locale, timeZone)
		if (method && expires) {
			return [t(i18n)`通过 ${method} 验证`, t(i18n)`有效至 ${expires}`]
		}
		if (method) return [t(i18n)`通过 ${method} 重新验证`]
		if (expires) return [t(i18n)`有效至 ${expires}`]
	}

	if (entry.action === 'sudo.denied' && detail) {
		const reason = typeof detail.reason === 'string' ? detail.reason : undefined
		const method =
			typeof detail.method === 'string' ? formatMethodLabel(i18n, detail.method) : undefined
		if (method && reason) return [t(i18n)`${method} 验证被拒（${reason}）`]
		if (reason) return [t(i18n)`验证被拒（${reason}）`]
		if (method) return [t(i18n)`${method} 验证未通过`]
	}

	if (entry.action === 'config.update' && detail && typeof detail.revision === 'number') {
		return [t(i18n)`配置版本 r${detail.revision}`]
	}

	if (entry.action === 'config.update_failed' && detail) {
		const rev = typeof detail.revision === 'number' ? `r${detail.revision}` : undefined
		const err = typeof detail.error === 'string' ? detail.error : undefined
		if (rev && err) return [t(i18n)`版本 ${rev} 应用失败：${err}`]
		if (err) return [err]
	}

	if ((entry.action === 'secret.set' || entry.action === 'secret.delete') && detail) {
		const key = typeof detail.key === 'string' ? detail.key : undefined
		const encrypted = detail.encrypted === true
		if (key) {
			return [
				entry.action === 'secret.set'
					? encrypted
						? t(i18n)`写入密钥 ${key}（客户端加密）`
						: t(i18n)`写入密钥 ${key}`
					: t(i18n)`删除密钥 ${key}`,
			]
		}
	}

	if ((entry.action === 'plugin.enable' || entry.action === 'plugin.disable') && detail) {
		const parts: string[] = []
		if (typeof detail.status === 'string') parts.push(formatStatusLabel(i18n, detail.status))
		if (typeof detail.source === 'string') {
			parts.push(t(i18n)`来源：${formatSourceLabel(i18n, detail.source)}`)
		}
		if (detail.safeMode === true) parts.push(t(i18n)`安全模式`)
		if (parts.length > 0) return parts
	}

	const pairs = formatAuditDetailPairs(entry, i18n, timeZone)
	if (pairs.length > 0) {
		return pairs.map((pair) => `${pair.label}：${pair.value}`)
	}

	return ['—']
}

export interface FormattedAuditTarget {
	readonly kindLabel: string
	readonly primary: string
	readonly secondary?: string
	readonly to?: string
}

export function formatAuditTarget(
	entry: AdminAuditEntry,
	i18n: I18n,
	actors: Readonly<Record<string, AuditActorInfo>>,
): FormattedAuditTarget | null {
	if (!entry.targetType && !entry.targetId) return null
	const kindLabel = targetTypeLabel(i18n, entry.targetType)
	const id = entry.targetId ?? ''

	if (entry.targetType === 'sudo' || entry.targetType === 'user') {
		const actor = id !== '' ? actors[id] : undefined
		if (actor) {
			return {
				kindLabel,
				primary: actor.displayName,
				secondary: `@${actor.handle}`,
				to: `/admin/users/${encodeURIComponent(actor.id)}`,
			}
		}
		return {
			kindLabel,
			primary: id !== '' ? shortenId(id) : '—',
			secondary: id.length > 12 ? id : undefined,
			to: id !== '' ? `/admin/users/${encodeURIComponent(id)}` : undefined,
		}
	}

	if (entry.targetType === 'plugin' || entry.targetType === 'config') {
		const meta = id !== '' ? getPluginMeta(id) : undefined
		return {
			kindLabel,
			primary: meta ? i18n._(meta.title) : id || '—',
			secondary: meta ? id : undefined,
			to: id !== '' ? `/admin/plugins?plugin=${encodeURIComponent(id)}` : undefined,
		}
	}

	if (entry.targetType === 'secret' && id.includes(':')) {
		const separatorIndex = id.indexOf(':')
		const pluginId = id.slice(0, separatorIndex)
		const secretKey = id.slice(separatorIndex + 1)
		const meta = getPluginMeta(pluginId)
		return {
			kindLabel,
			primary: `${meta ? i18n._(meta.title) : pluginId} / ${secretKey}`,
			secondary: pluginId,
			to: `/admin/plugins?plugin=${encodeURIComponent(pluginId)}`,
		}
	}

	return {
		kindLabel,
		primary: id !== '' ? id : '—',
	}
}

export function shortenId(id: string): string {
	if (id.length <= 14) return id
	return `${id.slice(0, 8)}…${id.slice(-4)}`
}
