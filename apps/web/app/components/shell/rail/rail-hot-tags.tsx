import { tagPath } from '@pluxum/domain'
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { Hash } from 'lucide-react'

import { getForumJson } from '../../../lib/query'
import { tagSummariesOf } from '../../../lib/tags'
import { StageLink } from '../../stage/stage'

const EXT_ID = 'forum-tags'
const HOT_STALE_MS = 60_000
const MAX_RAIL_TAGS = 5

/**
 * Compact hot-topics block placed below the rail's category list when `forum-tags` is enabled.
 * Shares the `['forum-tags', 'hot']` cache entry with the home sidebar.
 */
export function RailHotTags({
	enabled,
	activeTagName,
	settled,
}: {
	enabled: boolean
	activeTagName?: string
	settled: boolean
}) {
	const { t } = useLingui()
	const loaded = useQuery({
		queryKey: [EXT_ID, 'hot'],
		queryFn: async ({ signal }) => tagSummariesOf(await getForumJson(`/ext/${EXT_ID}/hot`, signal)),
		enabled,
		staleTime: HOT_STALE_MS,
	})
	const topTags = (loaded.data ?? []).slice(0, MAX_RAIL_TAGS)
	if (!enabled || topTags.length === 0) return null

	return (
		<div
			className={`grid grid-rows-[1fr] opacity-100 rail-mini:pointer-events-none rail-mini:grid-rows-[0fr] rail-mini:opacity-0 ${
				settled
					? 'transition-[grid-template-rows,opacity] duration-300 ease-[var(--stage-ease)]'
					: ''
			}`}
		>
			<div className="min-h-0 overflow-hidden">
				<div className="border-line-soft my-2.5 border-t" />
				<div className="px-0.5 pb-1">
					<span className="text-ink-weak/75 mb-1.5 block pl-2 text-meta font-bold tracking-[0.08em] uppercase">
						{t`热门话题`}
					</span>
					<div className="flex flex-wrap gap-1 pr-1 pl-2">
						{topTags.map((tag) => {
							const isActive = activeTagName === tag.name
							return (
								<StageLink
									key={tag.name}
									to={tagPath(tag.name)}
									prefetch="intent"
									aria-current={isActive ? 'page' : undefined}
									className={`inline-flex max-w-full items-center gap-1 rounded-[2px] border px-2 py-1 text-meta transition-colors ${
										isActive
											? 'border-accent bg-selected text-ink-strong font-bold'
											: 'border-line-soft bg-control/50 text-ink hover:border-line hover:bg-hover hover:text-ink-strong active:bg-pressed'
									}`}
								>
									<Hash
										aria-hidden
										size={11}
										className={isActive ? 'text-accent shrink-0' : 'text-ink-weak shrink-0'}
									/>
									<span className="truncate">{tag.name}</span>
									<span className="text-ink-weak/75 shrink-0 text-micro tabular-nums">
										{tag.threads}
									</span>
								</StageLink>
							)
						})}
					</div>
				</div>
			</div>
		</div>
	)
}
