import type { PostDto, ThreadDto } from '@pluxum/domain'
import { BookOpen } from 'lucide-react'
import { useCallback, useEffect } from 'react'
import { useFetcher, useRouteLoaderData } from 'react-router'
import { Trans, useLingui } from '@lingui/react/macro'

import { Tag } from '../../components/ui/display'
import { useThreadContext } from '../../lib/thread-context'
import type { loader as rootLoader } from '../../root'
import type { ExtActionResult } from '../../routes/ext-action'
import type { SlotProps } from '../slots'

const EXT_ID = 'forum-wiki'

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null
}

function isWikiEntity(entity: ThreadDto | PostDto): boolean {
	const value = entity.ext[EXT_ID]
	return record(value) && value.wiki === true
}

/** `thread.badges`: "Wiki" tag on threads whose opening post allows collaborative edits. */
export function WikiBadge({ thread, tagClassName }: SlotProps['thread.badges']) {
	if (!isWikiEntity(thread)) return null
	return (
		<Tag icon={BookOpen} className={tagClassName}>
			<Trans>Wiki</Trans>
		</Tag>
	)
}

/** `post.footer`: subtle collaboration hint on Wiki opening posts. */
export function WikiFooter({ post }: SlotProps['post.footer']) {
	if (post.number !== 1 || !isWikiEntity(post)) return null
	return (
		<p className="text-ink-weak flex items-center gap-1.5 px-4 pb-3 text-meta lg:px-5">
			<BookOpen aria-hidden size={13} />
			<Trans>Wiki 协作主楼 · 成员可直接编辑并保留修订历史</Trans>
		</p>
	)
}

/** `post.actions`: toggles collaborative Wiki mode on the opening post. */
export function WikiAction({ post, setMenuItems }: SlotProps['post.actions']) {
	const { t } = useLingui()
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer?.user ?? null
	const context = useThreadContext()
	const fetcher = useFetcher<ExtActionResult>()
	const { submit } = fetcher
	const active = isWikiEntity(post)

	const available =
		context !== null &&
		post.number === 1 &&
		!post.deleted &&
		viewer !== null &&
		(context.thread.author.id === viewer.id || context.can.moderate)

	const toggle = useCallback(() => {
		void submit(JSON.stringify({ postId: post.id, enabled: !active }), {
			method: 'post',
			action: `/ext/${EXT_ID}/toggle`,
			encType: 'application/json',
		})
	}, [submit, post.id, active])

	useEffect(() => {
		if (!available) {
			setMenuItems([])
			return
		}
		setMenuItems([
			{
				id: 'wiki-toggle',
				label: active ? t`取消 Wiki 协作` : t`设为 Wiki 协作楼`,
				onAction: toggle,
			},
		])
	}, [available, active, toggle, setMenuItems, t])

	return null
}
