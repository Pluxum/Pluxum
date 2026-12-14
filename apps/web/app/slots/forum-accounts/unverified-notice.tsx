import type { MetaDto } from '@pluxum/domain'
import { Trans, useLingui } from '@lingui/react/macro'

import { StageLink } from '../../components/stage/stage'
import { Notice } from '../../components/ui/display'
import { useResendVerification } from '../../lib/resend-verification'

/** Whether Pluxum Accounts marks the signed-in member as still having to confirm their address. */
export function isUnverified(meta: MetaDto | null): boolean {
	const ext = meta?.viewer.user?.ext?.['forum-accounts']
	return typeof ext === 'object' && ext !== null && 'unverified' in ext && ext.unverified === true
}

/** Above every page while the signed-in member's address is not confirmed, with a resend & settings link. */
export function UnverifiedNotice({
	meta,
	className,
}: {
	meta: MetaDto | null
	className?: string
}) {
	const { t } = useLingui()
	const { resend, busy, cooldown, error } = useResendVerification()
	const userHandle = meta?.viewer.user?.handle

	if (!isUnverified(meta)) return null

	return (
		<Notice tone="warning" className={className}>
			<span className="flex flex-wrap items-center gap-x-2 gap-y-1">
				<span>
					<Trans>验证邮箱后才能发帖和互动。</Trans>
				</span>
				{cooldown > 0 ? (
					<span className="text-ink-strong">{t`已发送，${cooldown} 秒后可重发`}</span>
				) : (
					<button
						type="button"
						onClick={() => void resend()}
						disabled={busy}
						className="text-ink-strong cursor-pointer underline underline-offset-2 disabled:opacity-50"
					>
						{busy ? t`发送中…` : t`重发验证邮件`}
					</button>
				)}
				{userHandle !== undefined && (
					<StageLink
						to={`/u/${userHandle}?tab=settings&section=security`}
						className="text-ink-strong underline underline-offset-2"
					>
						<Trans>修改邮箱</Trans>
					</StageLink>
				)}
				{error !== undefined && <span>{error}</span>}
			</span>
		</Notice>
	)
}
