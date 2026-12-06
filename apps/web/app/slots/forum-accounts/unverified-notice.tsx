import type { MetaDto } from '@pluxum/domain'
import { useEffect, useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'

import { StageLink } from '../../components/stage/stage'
import { Notice } from '../../components/ui/display'
import { apiErrorTextOfBody } from '../../lib/api-errors'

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
	const { t, i18n } = useLingui()
	const [busy, setBusy] = useState(false)
	const [cooldown, setCooldown] = useState(0)
	const [error, setError] = useState<string | null>(null)
	const userHandle = meta?.viewer.user?.handle

	useEffect(() => {
		if (cooldown <= 0) return undefined
		const timer = window.setTimeout(() => setCooldown((c) => Math.max(0, c - 1)), 1000)
		return () => window.clearTimeout(timer)
	}, [cooldown])

	if (!isUnverified(meta)) return null

	async function resend() {
		if (busy || cooldown > 0) return
		setBusy(true)
		setError(null)
		try {
			const response = await fetch('/api/forum/accounts/verify-resend', {
				method: 'POST',
				headers: { 'content-type': 'application/json', accept: 'application/json' },
				body: '{}',
			})
			if (response.ok) {
				setCooldown(60)
				return
			}
			const body: unknown = await response.json().catch(() => null)
			setError(apiErrorTextOfBody(i18n, body) ?? t`发送失败，请重试`)
		} catch {
			setError(t`网络错误，请重试`)
		} finally {
			setBusy(false)
		}
	}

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
				{error !== null && <span>{error}</span>}
			</span>
		</Notice>
	)
}
