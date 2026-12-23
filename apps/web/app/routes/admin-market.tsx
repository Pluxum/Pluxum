import { useLingui } from '@lingui/react/macro'
import { data } from 'react-router'
import { Notice } from '@pluxum/ui'

import type { Route } from './+types/admin-market'
import { MarketBrowser } from '../components/admin/market-browser'
import { usePluginReview } from '../components/admin/use-plugin-review'
import { marketPagesOrigin } from '../lib/market.server'
import { describeInstallFailure } from '../lib/plugin-install'

/** The plugin market as the forum's admins use it: find a plugin and start installing it. */
export function loader() {
	const marketOrigin = marketPagesOrigin()
	if (marketOrigin === null) throw data(null, { status: 404 })
	return { marketOrigin }
}

export default function AdminMarketRoute({ loaderData }: Route.ComponentProps) {
	const { i18n } = useLingui()
	const review = usePluginReview()
	return (
		<div className="flex flex-col gap-4">
			{review.failure && (
				<Notice tone="danger" animate>
					<span className="break-words">{describeInstallFailure(review.failure, i18n)}</span>
				</Notice>
			)}
			<MarketBrowser
				marketOrigin={loaderData.marketOrigin}
				busy={review.pending}
				onPick={(name) => void review.start(name)}
			/>
		</div>
	)
}
