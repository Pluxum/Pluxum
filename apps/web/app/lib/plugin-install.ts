// The review an admin reads before installing a plugin from npm, and what its failures mean.
import type { I18n, MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'

import type { PluginAdvisory } from './plugin-safety'

export interface PluginSqlFinding {
	readonly kind: string
	readonly line: number
	readonly endLine: number
}

export interface PluginReviewMigration {
	readonly filename: string
	readonly sql: string
	readonly destructiveFindings: readonly PluginSqlFinding[]
	/** The database already has it, so it does not run again. */
	readonly applied: boolean
}

export interface PluginReviewCapabilities {
	readonly database?: boolean
	readonly secrets?: boolean
	readonly storage?: boolean
	readonly network?: readonly string[]
	readonly slots?: readonly string[]
	readonly pages?: readonly string[]
	readonly permissions?: readonly string[]
	readonly hooks?: readonly string[]
}

export interface PluginReview {
	readonly reviewId: string
	readonly reviewDigest: string
	readonly expiresAt: string
	readonly id: string
	readonly packageName: string
	readonly version: string
	readonly installedVersion: string | null
	readonly title?: Readonly<Record<string, string>>
	readonly engine?: string
	readonly integrity: string | null
	readonly publisher?: string
	readonly publishedAt: string | null
	readonly deprecated?: string
	readonly provenance?: {
		readonly verified: boolean
		readonly issuer?: string
		readonly subject?: string
		readonly transparencyLogUrl?: string
	}
	/** The market reviewed exactly this package file. */
	readonly marketReviewed: boolean
	/** Signs that someone else made this version than the installed one. */
	readonly originChanges: readonly PluginOriginChange[]
	readonly advisories: readonly PluginAdvisory[]
	readonly cooldownBlocked: boolean
	readonly cooldownMs: number
	readonly fileCount: number
	readonly totalBytes: number
	readonly hasBrowserCode: boolean
	readonly capabilities: PluginReviewCapabilities | null
	readonly inject: readonly string[]
	readonly optional: readonly string[]
	readonly provides: string | null
	readonly dependencies: Readonly<Record<string, string>>
	readonly hasDestructiveSql: boolean
	readonly migrations: readonly PluginReviewMigration[]
}

export interface PluginOriginChange {
	readonly kind: 'provenance-lost' | 'repository-changed' | 'publisher-changed'
	readonly previous: string
	readonly current: string | null
}

/** A plugin page whose address is taken: by another extension, or by the host itself (null). */
export interface PageConflict {
	readonly path: string
	readonly extId: string | null
}

export interface PluginInstallOutcome {
	readonly pluginId: string
	readonly version: string
}

/** The plugin's own title in the reader's language, else in English, else in whatever it has. */
export function localizedTitle(
	title: Readonly<Record<string, string>> | undefined,
	locale: string,
): string | undefined {
	if (title === undefined) return undefined
	const language = locale.split('-')[0] ?? locale
	return title[locale] ?? title[language] ?? title.en ?? Object.values(title)[0]
}

export function formatBytes(bytes: number, locale: string): string {
	const [value, unit] =
		bytes < 1024
			? [bytes, 'B']
			: bytes < 1024 * 1024
				? [bytes / 1024, 'KiB']
				: [bytes / (1024 * 1024), 'MiB']
	return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value)} ${unit}`
}

/** SQL split into lines, each marked when it belongs to a statement that can lose data. */
export function markDestructiveLines(migration: PluginReviewMigration): ReadonlyArray<{
	readonly number: number
	readonly text: string
	readonly destructive: boolean
}> {
	return migration.sql.split('\n').map((text, index) => {
		const number = index + 1
		return {
			number,
			text,
			destructive: migration.destructiveFindings.some(
				({ line, endLine }) => number >= line && number <= endLine,
			),
		}
	})
}

/** `reason`: the server's message names something the label cannot, so it is shown as well. */
const INSTALL_ERRORS: Readonly<Record<string, { label: MessageDescriptor; reason?: true }>> = {
	INVALID_PACKAGE_SPEC: { label: msg`包名或版本号格式不正确` },
	PACKAGE_NOT_FOUND: { label: msg`npm 上没有这个包或版本` },
	REGISTRY_UNAVAILABLE: { label: msg`暂时连不上 npm，请稍后重试`, reason: true },
	INTEGRITY_MISMATCH: { label: msg`下载内容与 npm 公布的校验值不一致，已拒绝` },
	ARCHIVE_TOO_LARGE: { label: msg`插件包超出大小限制`, reason: true },
	ARCHIVE_REJECTED: { label: msg`这不是有效的 Pluxum 插件包`, reason: true },
	SYMLINK_VIOLATION: { label: msg`插件包含有不允许的链接文件，已拒绝` },
	PROVENANCE_INVALID: { label: msg`来源证明无效，已拒绝`, reason: true },
	PROVENANCE_UNAVAILABLE: { label: msg`暂时无法核对来源证明，请稍后重试`, reason: true },
	ENGINE_INCOMPATIBLE: { label: msg`插件与当前 Pluxum 版本不兼容`, reason: true },
	MANIFEST_MISMATCH: { label: msg`插件包内的名称或版本与 npm 上的不一致`, reason: true },
	PLUGIN_ID_CONFLICT: { label: msg`插件 ID 与内置插件冲突` },
	SOURCE_MISMATCH: { label: msg`同一 ID 的插件来自另一个 npm 包，需先卸载`, reason: true },
	VERSION_ALREADY_INSTALLED: { label: msg`本机已有这个版本，可在插件详情中切换` },
	DOWNGRADE_BLOCKED: { label: msg`不能安装比当前更旧的版本`, reason: true },
	INVALID_REVIEW: { label: msg`审阅已过期，请重新获取` },
	STAGED_FILES_CHANGED: { label: msg`插件文件在审阅后被改动，请重新获取` },
	COOLDOWN_BLOCKED: { label: msg`发布时间过短，需确认跳过等待期` },
	DESTRUCTIVE_SQL_UNCONFIRMED: { label: msg`需先确认会丢失数据的 SQL` },
	ORIGIN_CHANGE_UNCONFIRMED: { label: msg`需先确认来源变化` },
	ADVISORY_BLOCKED: { label: msg`这个版本已被召回，不能安装`, reason: true },
	MISSING_SERVICES: { label: msg`插件依赖的服务没有运行`, reason: true },
	SERVICE_CONFLICT: { label: msg`插件提供的服务已由其他插件提供`, reason: true },
	SAFE_MODE: { label: msg`安全模式下不能安装插件` },
	RESTART_REQUIRED: { label: msg`需重启 Pluxum 后才能安装这个版本` },
	MIGRATION_FAILED: { label: msg`数据库迁移失败，已恢复原来的插件`, reason: true },
	ACTIVATION_FAILED: { label: msg`插件启动失败，已恢复原来的插件`, reason: true },
	UNKNOWN_VERSION: { label: msg`本机没有这个插件或版本` },
}

export interface InstallFailure {
	readonly code?: string
	readonly message: string
	readonly sudoRequired: boolean
}

export function describeInstallFailure(failure: InstallFailure, i18n: I18n): string {
	if (failure.sudoRequired) return i18n._(msg`请先验证身份，再重试`)
	const known =
		failure.code !== undefined && Object.hasOwn(INSTALL_ERRORS, failure.code)
			? INSTALL_ERRORS[failure.code]
			: undefined
	if (known === undefined) return failure.message
	return known.reason ? `${i18n._(known.label)}: ${failure.message}` : i18n._(known.label)
}
