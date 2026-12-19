import { tagPath } from '@pluxum/domain'
import { Hash } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { Trans, useLingui } from '@lingui/react/macro'
import { Panel, StageLink } from '@pluxum/ui'

import { tagSummariesOf } from './types.ts'

const EXT_ID = 'forum-tags'
const HOT_STALE_MS = 60_000

async function hotTags(signal: AbortSignal) {
	const response = await fetch(`/api/forum/ext/${EXT_ID}/hot`, {
		headers: { accept: 'application/json' },
		signal,
	})
	if (!response.ok) throw new Error(`${response.status} /ext/${EXT_ID}/hot`)
	return tagSummariesOf(await response.json())
}

/** `home.sidebar`: 「热门话题」, the topics with the most threads active this week. */
export function HotTags() {
	const { t } = useLingui()
	const loaded = useQuery({
		queryKey: [EXT_ID, 'hot'],
		queryFn: ({ signal }) => hotTags(signal),
		staleTime: HOT_STALE_MS,
	})
	const items = loaded.data ?? []
	if (items.length === 0) return null
	return (
		<section aria-labelledby="hot-tags-heading">
			<h2 id="hot-tags-heading" className="section-label mb-3">
				<Trans>热门话题</Trans>
			</h2>
			<Panel className="px-3 py-2">
				<ul aria-label={t`热门话题`}>
					{items.map((tag, index) => {
						const threads = tag.threads
						return (
							<li key={tag.name}>
								<StageLink
									to={tagPath(tag.name)}
									prefetch="intent"
									className="hover:bg-hover flex items-center gap-2 rounded-[2px] px-2 py-2"
								>
									<span
										className={`w-4 shrink-0 text-meta tabular-nums ${index < 3 ? 'text-accent font-bold' : 'text-ink-weak'}`}
									>
										{index + 1}
									</span>
									<Hash aria-hidden size={13} className="text-ink-weak shrink-0" />
									<span className="text-ink min-w-0 flex-1 truncate">{tag.name}</span>
									<span className="text-ink-weak shrink-0 text-meta tabular-nums">
										{t`${threads} 帖`}
									</span>
								</StageLink>
							</li>
						)
					})}
				</ul>
			</Panel>
		</section>
	)
}
