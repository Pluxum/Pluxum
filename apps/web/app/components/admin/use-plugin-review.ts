import { useStageNavigate } from '@pluxum/ui'
import { useState } from 'react'

import { mutateAdminRuntimeJson } from '../../lib/admin-p4'
import type { InstallFailure, PluginReview } from '../../lib/plugin-install'

export const INSTALL_PAGE = '/admin/plugins/install'

/** Downloads and checks a package, then opens its review; `failure` says why it could not. */
export function usePluginReview() {
	const navigate = useStageNavigate()
	const [pending, setPending] = useState(false)
	const [failure, setFailure] = useState<InstallFailure | null>(null)
	const start = async (name: string, version = '') => {
		if (pending || name === '') return
		setPending(true)
		setFailure(null)
		const result = await mutateAdminRuntimeJson<PluginReview>('/admin/plugin-reviews', {
			method: 'POST',
			body: JSON.stringify({ name, version: version || undefined }),
		})
		setPending(false)
		if (!result.ok) {
			setFailure(result)
			return
		}
		await navigate(`${INSTALL_PAGE}?review=${encodeURIComponent(result.data.reviewId)}`)
	}
	return { pending, failure, start }
}
