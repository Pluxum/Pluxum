import { Trans, useLingui } from '@lingui/react/macro'
import { ButtonLink, Button, Notice, Tag, type ButtonSize } from '@pluxum/ui'

import type { MarketEntry } from '../../lib/market'
import { describeInstallFailure } from '../../lib/plugin-install'
import { ADVISORY_LEVELS, type PluginAdvisoryLevel } from '../../lib/plugin-safety'
import type { PluginReviewStarter } from './use-plugin-review'

export function MarketMarks({
	entry,
}: {
	entry: Pick<MarketEntry, 'reviewed' | 'advisory'> & Partial<Pick<MarketEntry, 'deprecated'>>
}) {
	return (
		<>
			{entry.reviewed && (
				<Tag tone="success">
					<Trans>已审核</Trans>
				</Tag>
			)}
			{entry.advisory !== null && <AdvisoryTag level={entry.advisory} />}
			{typeof entry.deprecated === 'string' && (
				<Tag tone="warning">
					<Trans>作者已弃用</Trans>
				</Tag>
			)}
		</>
	)
}

const isAdvisoryLevel = (level: string): level is PluginAdvisoryLevel =>
	Object.hasOwn(ADVISORY_LEVELS, level)

/** How bad a recall is. A level a newer market knows and this site does not still shows. */
function AdvisoryTag({ level }: { level: string }) {
	const { i18n } = useLingui()
	if (!isAdvisoryLevel(level)) {
		return (
			<Tag tone="warning">
				<Trans>有召回提示</Trans>
			</Tag>
		)
	}
	const { label, tone } = ADVISORY_LEVELS[level]
	return <Tag tone={tone}>{i18n._(label)}</Tag>
}

/**
 * Starts installing the version the market shows, not whatever npm has by now: a newer one may
 * still wait for the market's reviewers.
 */
export function InstallAction({
	entry,
	review,
	size = 'sm',
	isDisabled = false,
}: {
	entry: MarketEntry
	review: PluginReviewStarter
	size?: ButtonSize
	/** Something else on the page is being fetched. */
	isDisabled?: boolean
}) {
	const { installedVersion, version } = entry
	if (installedVersion !== null && !entry.upgrade) {
		return (
			<ButtonLink
				to={`/admin/plugins?plugin=${encodeURIComponent(entry.id)}`}
				size={size}
				tone="ghost"
				className="relative z-10"
			>
				<Trans>已安装，去管理</Trans>
			</ButtonLink>
		)
	}
	if (!entry.compatible) {
		return (
			<span className="text-ink-weak text-meta">
				<Trans>需要其他版本的 Pluxum</Trans>
			</span>
		)
	}
	return (
		<Button
			type="button"
			size={size}
			tone={size === 'md' ? 'primary' : 'secondary'}
			className="relative z-10"
			isPending={review.pending === entry.package}
			isDisabled={isDisabled || review.pending !== null}
			onPress={() => void review.start({ name: entry.package, version, marketId: entry.id })}
		>
			{installedVersion === null ? <Trans>安装</Trans> : <Trans>升级到 v{version}</Trans>}
		</Button>
	)
}

/** Why the package could not be fetched, beside the button that asked for it. */
export function InstallFailureNotice({
	name,
	review: { failure },
}: {
	name: string
	review: PluginReviewStarter
}) {
	const { i18n } = useLingui()
	if (failure?.name !== name) return null
	return (
		// Above the box that makes a market row one link.
		<Notice tone="danger" animate className="relative z-10 w-full">
			<span className="break-words">{describeInstallFailure(failure, i18n)}</span>
		</Notice>
	)
}
