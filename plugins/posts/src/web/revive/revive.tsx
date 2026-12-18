import type { PostDto, ThreadDto } from '@pluxum/domain'
import { Hourglass } from 'lucide-react'
import { useLingui } from '@lingui/react/macro'

import { Tag } from '@pluxum/ui'

/** What the `thread.badges` slot hands its components. */
type ThreadBadgesProps = Readonly<{ thread: ThreadDto; tagClassName?: string }>
/** What the `post.before` slot hands its components. */
type PostBeforeProps = Readonly<{ post: PostDto; thread: ThreadDto }>

const EXT_ID = 'forum-revive'

/** How many days a thread or reply slept. Plugin data crosses the API untyped, so it is checked. */
function dormantDaysOf(entity: ThreadDto | PostDto): number | null {
	const value = entity.ext[EXT_ID]
	if (typeof value !== 'object' || value === null || !('dormantDays' in value)) return null
	const days = value.dormantDays
	return typeof days === 'number' && Number.isSafeInteger(days) && days > 0 ? days : null
}

/** `thread.badges`: 「沉睡 N 天」 for a week after a reply woke the thread. */
export function RevivedBadge({ thread, tagClassName }: ThreadBadgesProps) {
	const { t } = useLingui()
	const days = dormantDaysOf(thread)
	if (days === null) return null
	return (
		<Tag icon={Hourglass} className={tagClassName}>
			{t`沉睡 ${days} 天`}
		</Tag>
	)
}

/** `post.before`: a divider above the reply that woke the thread, 「N 天后的回复」. */
export function RevivalDivider({ post }: PostBeforeProps) {
	const { t } = useLingui()
	const days = dormantDaysOf(post)
	if (days === null) return null
	return (
		<li
			role="separator"
			aria-label={t`${days} 天后的回复`}
			className="text-ink-weak flex items-center gap-3 px-4 py-3 text-meta lg:px-0"
		>
			<span aria-hidden className="border-line flex-1 border-t border-dashed" />
			<span className="flex items-center gap-1.5">
				<Hourglass aria-hidden size={12} />
				{t`${days} 天后的回复`}
			</span>
			<span aria-hidden className="border-line flex-1 border-t border-dashed" />
		</li>
	)
}
