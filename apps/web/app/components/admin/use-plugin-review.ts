import { useStageNavigate } from '@pluxum/ui'
import { useState } from 'react'

import { mutateAdminRuntimeJson } from '../../lib/admin-p4'
import type { InstallFailure, PluginReview } from '../../lib/plugin-install'

export const INSTALL_PAGE = '/admin/plugins/install'
/** Names the market plugin an install started from, so that leaving it leads back there. */
export const FROM_MARKET_PARAM = 'market'

export const marketPluginPage = (id: string) => `/admin/market/p/${encodeURIComponent(id)}`

/** The market at a search and a page of it; with `id`, one plugin with that list beside it. */
export function marketHref(q: string, page = 1, id?: string): string {
	const query = new URLSearchParams()
	if (q !== '') query.set('q', q)
	if (page > 1) query.set('page', String(page))
	const path = id === undefined ? '/admin/market' : marketPluginPage(id)
	return query.size > 0 ? `${path}?${query}` : path
}

export interface ReviewRequest {
	readonly name: string
	/** npm's latest when absent. */
	readonly version?: string
	/** The plugin's ID when it was picked in the market. */
	readonly marketId?: string
}

/**
 * Downloads and checks a package, then opens its review. `pending` and `failure` name the package
 * they are about, so a list can show them where the admin pressed.
 */
export function usePluginReview() {
	const navigate = useStageNavigate()
	const [pending, setPending] = useState<string | null>(null)
	const [failure, setFailure] = useState<(InstallFailure & { readonly name: string }) | null>(null)
	const start = async ({ name, version, marketId }: ReviewRequest) => {
		if (pending !== null || name === '') return
		setPending(name)
		setFailure(null)
		const result = await mutateAdminRuntimeJson<PluginReview>('/admin/plugin-reviews', {
			method: 'POST',
			body: JSON.stringify({ name, version: version || undefined }),
		})
		setPending(null)
		if (!result.ok) {
			setFailure({ ...result, name })
			return
		}
		// The package stays in the address, so an expired review can be fetched again in one press.
		const query = new URLSearchParams({ review: result.data.reviewId, name })
		if (version) query.set('version', version)
		if (marketId !== undefined) query.set(FROM_MARKET_PARAM, marketId)
		await navigate(`${INSTALL_PAGE}?${query}`)
	}
	return { pending, failure, start }
}

export type PluginReviewStarter = ReturnType<typeof usePluginReview>
