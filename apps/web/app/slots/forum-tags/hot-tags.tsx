import { tagPath } from '@pluxum/domain'
import { useQuery } from '@tanstack/react-query'
import { Trans, useLingui } from '@lingui/react/macro'

import { StageLink } from '../../components/stage/stage'
import { Panel } from '../../components/ui/display'
import { getForumJson } from '../../lib/query'
import { tagSummariesOf } from '../../lib/tags'

const EXT_ID = 'forum-tags'
const HOT_STALE_MS = 60_000

/** `home.sidebar`: 「热门话题」, the topics with the most threads active this week. */
export function HotTags() {
	const { t } = useLingui()
	const loaded = useQuery({
		queryKey: [EXT_ID, 'hot'],
		queryFn: async ({ signal }) => tagSummariesOf(await getForumJson(`/ext/${EXT_ID}/hot`, signal)),
		staleTime: HOT_STALE_MS,
	})
	const items = loaded.data ?? []
	if (items.length === 0) return null
	return (
		<Panel className="px-3 py-3">
			<h3 className="text-ink-weak px-2 pb-1 text-meta">
				<Trans>热门话题</Trans>
			</h3>
			<ul aria-label={t`热门话题`}>
				{items.map((tag, index) => {
					const threads = tag.threads
					return (
						<li key={tag.name}>
							<StageLink
								to={tagPath(tag.name)}
								prefetch="intent"
								className="hover:bg-hover flex items-baseline gap-2 rounded-[2px] px-2 py-1.5"
							>
								<span
									className={`w-4 shrink-0 text-meta tabular-nums ${index < 3 ? 'text-accent font-bold' : 'text-ink-weak'}`}
								>
									{index + 1}
								</span>
								<span className="text-ink min-w-0 flex-1 truncate">#{tag.name}#</span>
								<span className="text-ink-weak shrink-0 text-meta tabular-nums">
									{t`${threads} 帖`}
								</span>
							</StageLink>
						</li>
					)
				})}
			</ul>
		</Panel>
	)
}
