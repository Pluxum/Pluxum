import type { MetaDto } from '@pluxum/domain'
import { useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'

import { Notice } from '../../components/ui/display'
import { apiErrorTextOfBody } from '../../lib/api-errors'

/** Whether Pluxum Accounts marks the signed-in member as still having to confirm their address. */
export function isUnverified(meta: MetaDto | null): boolean {
	const ext = meta?.viewer.user?.ext?.['forum-accounts']
	return typeof ext === 'object' && ext !== null && 'unverified' in ext && ext.unverified === true
}

/** Above every page while the signed-in member's address is not confirmed, with a resend. */
export function UnverifiedNotice({
	meta,
	className,
}: {
	meta: MetaDto | null
	className?: string
}) {
	const { t, i18n } = useLingui()
	const [state, setState] = useState<'idle' | 'busy' | 'sent'>('idle')
	const [error, setError] = useState<string | null>(null)
	if (!isUnverified(meta)) return null

	async function resend() {
		setState('busy')
		setError(null)
		try {
			const response = await fetch('/api/forum/accounts/verify-resend', {
				method: 'POST',
				headers: { 'content-type': 'application/json', accept: 'application/json' },
				body: '{}',
			})
			if (response.ok) {
				setState('sent')
				return
			}
			const body: unknown = await response.json().catch(() => null)
			setError(apiErrorTextOfBody(i18n, body) ?? t`发送失败，请重试`)
		} catch {
			setError(t`网络错误，请重试`)
		}
		setState('idle')
	}

	return (
		<Notice tone="warning" className={className}>
			<span>
				<Trans>验证邮箱后才能发帖和互动。</Trans>{' '}
				{state === 'sent' ? (
					<Trans>已发送</Trans>
				) : (
					<button
						type="button"
						onClick={() => void resend()}
						disabled={state === 'busy'}
						className="text-ink-strong underline underline-offset-2 disabled:opacity-50"
					>
						<Trans>重发验证邮件</Trans>
					</button>
				)}
				{error !== null && <span className="ml-2">{error}</span>}
			</span>
		</Notice>
	)
}
