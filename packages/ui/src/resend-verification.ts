import { useLingui } from '@lingui/react/macro'
import { useEffect, useState } from 'react'

import { postForumJson } from './forum-json.ts'

/** Sends a verification-email resend request with a 60-second cooldown and error feedback. */
export function useResendVerification() {
	const { t, i18n } = useLingui()
	const [busy, setBusy] = useState(false)
	const [cooldown, setCooldown] = useState(0)
	const [sent, setSent] = useState(false)
	const [error, setError] = useState<string | undefined>(undefined)

	useEffect(() => {
		if (cooldown <= 0) return undefined
		const timer = window.setTimeout(() => setCooldown((c) => Math.max(0, c - 1)), 1000)
		return () => window.clearTimeout(timer)
	}, [cooldown])

	const resend = async () => {
		if (busy || cooldown > 0) return
		setBusy(true)
		setError(undefined)
		setSent(false)
		try {
			await postForumJson(
				'/accounts/verify-resend',
				{},
				{ i18n, fallbackError: t`发送失败，请重试` },
			)
			setSent(true)
			setCooldown(60)
		} catch (caught) {
			setError(
				caught instanceof Error && caught.message !== '' ? caught.message : t`发送失败，请重试`,
			)
		} finally {
			setBusy(false)
		}
	}

	return { resend, busy, cooldown, sent, error }
}
