import type { I18n, MessageDescriptor } from '@lingui/core'
import { msg, t } from '@lingui/core/macro'
import { formatDateTime, type TagTone } from '@pluxum/ui'

import { formatOidcProviderName, isPlainObject, type AdminAuditEntry } from './admin-p4'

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
		description: msg`挂载 HTTP 请求入口并分发到各扩展与 API 路由。`,
		category: 'core',
	},
	core: {
		title: msg`论坛核心`,
		description: msg`提供版块、主题、帖子、角色权限与站点设置等基础能力。`,
		category: 'core',
	},
	api: {
		title: msg`API 服务`,
		description: msg`注册对外 HTTP API 路由并统一处理鉴权与错误响应。`,
		category: 'core',
	},
	auth: {
		title: msg`身份认证`,
		description: msg`管理登录会话、OIDC 外部登录与敏感操作二次验证。`,
		category: 'core',
	},
	accounts: {
		title: msg`本地账号`,
		description: msg`支持本地注册、密码登录、邮箱验证与密码找回。`,
		category: 'core',
	},
	cache: {
		title: msg`缓存服务`,
		description: msg`提供内存或 Redis 缓存策略以降低数据库负载。`,
		category: 'core',
	},
	markdown: {
		title: msg`Markdown 渲染`,
		description: msg`将帖子 Markdown 内容解析并消毒为安全的 HTML。`,
		category: 'content',
	},
	posts: {
		title: msg`帖子增强`,
		description: msg`提供点赞、采纳解答、草稿保存、@提及与阅读进度。`,
		category: 'content',
	},
	modes: {
		title: msg`主题模式`,
		description: msg`支持投票、Wiki 协作楼层、实时串、定时发帖与匿名树洞。`,
		category: 'content',
	},
	tags: {
		title: msg`标签系统`,
		description: msg`为主题添加分类标签，支持聚合筛选与热门标签展示。`,
		category: 'content',
	},
	collections: {
		title: msg`收藏合集`,
		description: msg`允许成员创建主题合集并整理感兴趣的讨论。`,
		category: 'content',
	},
	annotations: {
		title: msg`段落批注`,
		description: msg`支持在帖子正文内添加行内批注与补充说明。`,
		category: 'content',
	},
	quotes: {
		title: msg`引用摘录`,
		description: msg`支持跨帖引用片段并自动保留来源回溯卡片。`,
		category: 'content',
	},
	forks: {
		title: msg`分叉主题`,
		description: msg`从某条回复派生出独立新主题并保留讨论溯源。`,
		category: 'content',
	},
	bounty: {
		title: msg`积分悬赏`,
		description: msg`允许发布悬赏奖励优质回复，并自动结算过期退回。`,
		category: 'content',
	},
	weather: {
		title: msg`版块热度`,
		description: msg`根据近期发帖活跃度计算并展示版块热度天气状态。`,
		category: 'content',
	},
	search: {
		title: msg`全文搜索`,
		description: msg`提供主题与帖子的关键词检索及搜索索引重建。`,
		category: 'content',
	},
	footer: {
		title: msg`页脚信息`,
		description: msg`自定义站点页脚链接、版权声明与补充说明文字。`,
		category: 'content',
	},
	messages: {
		title: msg`私信对话`,
		description: msg`提供成员间的一对一私信聊天与未读消息提醒。`,
		category: 'social',
	},
	follows: {
		title: msg`关注关系`,
		description: msg`支持关注其他成员并跟踪其最新发布与动态。`,
		category: 'social',
	},
	presence: {
		title: msg`在线在场`,
		description: msg`实时统计当前正在阅读同一主题的成员人数。`,
		category: 'social',
	},
	moderation: {
		title: msg`内容审核`,
		description: msg`提供举报审核队列、用户封禁管理与审核操作记录。`,
		category: 'moderation',
	},
	rates: {
		title: msg`速率限制`,
		description: msg`限制发帖、回复及敏感接口频率，防止刷屏与滥用。`,
		category: 'moderation',
	},
	trust: {
		title: msg`信任等级`,
		description: msg`根据活跃度自动评估成员信任等级（TL0–TL4）及权限。`,
		category: 'moderation',
	},
	notifications: {
		title: msg`站内通知`,
		description: msg`汇聚回复、提及与系统提醒，管理未读计数与已读状态。`,
		category: 'notifications',
	},
	mail: {
		title: msg`邮件投递`,
		description: msg`通过 SMTP 发送邮箱验证、密码重置与重要提醒邮件。`,
		category: 'notifications',
	},
	digest: {
		title: msg`社区周报`,
		description: msg`定期汇总精选讨论并向订阅成员发送邮件摘要。`,
		category: 'notifications',
	},
	push: {
		title: msg`桌面推送`,
		description: msg`通过 Web Push 向浏览器发送实时桌面通知。`,
		category: 'notifications',
	},
	attachments: {
		title: msg`附件与头像`,
		description: msg`处理图片与文件上传、头像裁剪及对象存储管理。`,
		category: 'media',
	},
	og: {
		title: msg`分享图缓存`,
		description: msg`生成链接预览与 Open Graph 分享图并管理缓存。`,
		category: 'media',
	},
	activitypub: {
		title: msg`联邦互通`,
		description: msg`通过 ActivityPub 协议与 Fediverse 远程账号互通。`,
		category: 'integrations',
	},
	agents: {
		title: msg`AI 与机器人`,
		description: msg`管理 Bot 令牌、Webhook 回调以及智能摘要与翻译。`,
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
	{ action: 'plugin.enable', label: msg`启用插件`, tone: 'success' },
	{ action: 'plugin.disable', label: msg`停用插件`, tone: 'warning' },
	{ action: 'plugin.install', label: msg`安装插件`, tone: 'success' },
	{ action: 'plugin.upgrade', label: msg`升级插件`, tone: 'accent' },
	{ action: 'plugin.rollback', label: msg`回滚插件`, tone: 'warning' },
	{ action: 'plugin.uninstall', label: msg`卸载插件`, tone: 'danger' },
	{ action: 'config.update', label: msg`更新配置`, tone: 'accent' },
	{ action: 'config.update_failed', label: msg`配置更新失败`, tone: 'danger' },
	{ action: 'secret.set', label: msg`设置密钥`, tone: 'warning' },
	{ action: 'secret.delete', label: msg`删除密钥`, tone: 'danger' },
	{ action: 'user.banned', label: msg`封禁用户`, tone: 'danger' },
	{ action: 'user.unbanned', label: msg`解封用户`, tone: 'success' },
	{ action: 'report.created', label: msg`创建举报`, tone: 'warning' },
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
	{ value: 'plugin', label: msg`插件` },
	{ value: 'config', label: msg`配置` },
	{ value: 'secret', label: msg`密钥` },
	{ value: 'sudo', label: msg`提权会话` },
	{ value: 'user', label: msg`用户` },
	{ value: 'report', label: msg`举报` },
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
	pluginId: msg`插件`,
	key: msg`密钥名称`,
	encrypted: msg`客户端加密`,
	kid: msg`密钥编号`,
	error: msg`错误信息`,
	reason: msg`原因`,
	version: msg`版本`,
	fromVersion: msg`原版本`,
	toVersion: msg`目标版本`,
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

/** Produces a concise natural-language summary for audit table rows and the overview feed. */
export function formatAuditSummary(entry: AdminAuditEntry, i18n: I18n, timeZone: string): string {
	const detail = isPlainObject(entry.detail) ? entry.detail : null

	if (entry.action === 'sudo.grant' && detail) {
		const method =
			typeof detail.method === 'string' ? formatMethodLabel(i18n, detail.method) : undefined
		const expires = formatAuditTimestamp(detail.expiresAt, i18n.locale, timeZone)
		if (method && expires) return t(i18n)`通过 ${method} 验证 · 有效至 ${expires}`
		if (method) return t(i18n)`通过 ${method} 重新验证`
		if (expires) return t(i18n)`有效至 ${expires}`
	}

	if (entry.action === 'sudo.denied' && detail) {
		const reason = typeof detail.reason === 'string' ? detail.reason : undefined
		const method =
			typeof detail.method === 'string' ? formatMethodLabel(i18n, detail.method) : undefined
		if (method && reason) return t(i18n)`${method} 验证被拒（${reason}）`
		if (reason) return t(i18n)`验证被拒（${reason}）`
		if (method) return t(i18n)`${method} 验证未通过`
	}

	if (entry.action === 'config.update' && detail && typeof detail.revision === 'number') {
		return t(i18n)`配置版本 r${detail.revision}`
	}

	if (entry.action === 'config.update_failed' && detail) {
		const rev = typeof detail.revision === 'number' ? `r${detail.revision}` : undefined
		const err = typeof detail.error === 'string' ? detail.error : undefined
		if (rev && err) return t(i18n)`版本 ${rev} 应用失败：${err}`
		if (err) return err
	}

	if ((entry.action === 'secret.set' || entry.action === 'secret.delete') && detail) {
		const key = typeof detail.key === 'string' ? detail.key : undefined
		const encrypted = detail.encrypted === true
		if (key) {
			return entry.action === 'secret.set'
				? encrypted
					? t(i18n)`写入密钥 ${key}（客户端加密）`
					: t(i18n)`写入密钥 ${key}`
				: t(i18n)`删除密钥 ${key}`
		}
	}

	if ((entry.action === 'plugin.enable' || entry.action === 'plugin.disable') && detail) {
		const parts: string[] = []
		if (typeof detail.status === 'string') parts.push(formatStatusLabel(i18n, detail.status))
		if (typeof detail.source === 'string') {
			parts.push(t(i18n)`来源：${formatSourceLabel(i18n, detail.source)}`)
		}
		if (detail.safeMode === true) parts.push(t(i18n)`安全模式`)
		if (parts.length > 0) return parts.join(' · ')
	}

	const pairs = formatAuditDetailPairs(entry, i18n, timeZone)
	if (pairs.length > 0) {
		return pairs.map((pair) => `${pair.label}：${pair.value}`).join(' · ')
	}

	return '—'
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
