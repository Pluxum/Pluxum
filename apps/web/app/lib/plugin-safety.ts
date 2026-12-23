// What the market's signed safety list says about installed plugins, as /admin shows it.
import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import type { TagTone } from '@pluxum/ui'

export type PluginAdvisoryLevel = 'abandoned' | 'vulnerable' | 'blocked' | 'malicious'

export interface PluginAdvisory {
	readonly id: string
	readonly package: string
	/** semver range of the affected versions. */
	readonly versions: string
	readonly level: PluginAdvisoryLevel
	/** What is wrong, by language. */
	readonly reason: Readonly<Record<string, string>>
	readonly fixedIn?: string
	readonly replacement?: string
	readonly url?: string
	readonly publishedAt: string
}

export interface PluginAlert {
	readonly pluginId: string
	readonly packageName: string
	readonly version: string
	readonly title?: Readonly<Record<string, string>>
	/** Stopped because of it. */
	readonly quarantined: boolean
	readonly advisory: PluginAdvisory
}

export interface PluginSafety {
	/** `null` on a host without a safety list. */
	readonly list: {
		readonly sequence: number | null
		readonly issuedAt: string | null
		readonly expired: boolean
		readonly checkedAt: string | null
		readonly error: string | null
		readonly autoDisable: boolean
	} | null
	readonly alerts: readonly PluginAlert[]
}

export const NO_PLUGIN_SAFETY: PluginSafety = { list: null, alerts: [] }

export const ADVISORY_LEVELS: Readonly<
	Record<PluginAdvisoryLevel, { readonly label: MessageDescriptor; readonly tone: TagTone }>
> = {
	abandoned: { label: msg`已停止维护`, tone: 'neutral' },
	vulnerable: { label: msg`有安全漏洞`, tone: 'warning' },
	blocked: { label: msg`已禁止安装`, tone: 'danger' },
	malicious: { label: msg`恶意插件`, tone: 'danger' },
}
