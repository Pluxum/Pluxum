import { isRecord, type PostDto, type ThreadDto } from '@pluxum/domain'
import { BookOpen } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useRouteLoaderData } from 'react-router'
import { Trans, useLingui } from '@lingui/react/macro'

import { MetaItem, MetaList, Tag } from '../../components/ui/display'
import { ConfirmDialog, ErrorDialog } from '../../components/ui/overlay'
import { useExtAction } from '../../lib/ext-action'
import { useThreadContext } from '../../lib/thread-context'
import type { loader as rootLoader } from '../../root'
import type { ExtActionResult } from '../../routes/ext-action'
import type { SlotProps } from '../slots'

const EXT_ID = 'forum-wiki'

function isWikiEntity(entity: ThreadDto | PostDto): boolean {
	const value = entity.ext[EXT_ID]
	return isRecord(value) && value.wiki === true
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
		<div className="text-ink-weak flex items-center gap-1.5 px-4 pb-3 text-meta lg:px-5">
			<BookOpen aria-hidden size={13} className="shrink-0" />
			<MetaList className="flex-wrap gap-y-0.5">
				<MetaItem tone="primary">
					<Trans>Wiki 协作主楼</Trans>
				</MetaItem>
				<MetaItem>
					<Trans>成员可直接编辑并保留修订历史</Trans>
				</MetaItem>
			</MetaList>
		</div>
	)
}

/** `post.actions`: toggles collaborative Wiki mode on the opening post. */
export function WikiAction({ post, setMenuItems }: SlotProps['post.actions']) {
	const { t } = useLingui()
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer?.user ?? null
	const context = useThreadContext()
	const action = useExtAction(EXT_ID)
	const { submit, busy, error, errorData } = action
	const active = isWikiEntity(post)

	const available =
		context !== null &&
		post.number === 1 &&
		!post.deleted &&
		viewer !== null &&
		(context.thread.author.id === viewer.id || context.can.moderate)

	const [dismissedError, setDismissedError] = useState<ExtActionResult | null>(null)
	const [confirmDisable, setConfirmDisable] = useState(false)
	const errorOpen = error !== undefined && dismissedError !== errorData

	const submitToggle = useCallback(() => {
		submit('toggle', { postId: post.id, enabled: !active })
	}, [submit, post.id, active])

	const toggle = useCallback(() => {
		if (active) {
			setConfirmDisable(true)
			return
		}
		submitToggle()
	}, [active, submitToggle])

	useEffect(() => {
		if (!available) {
			setMenuItems([])
			return
		}
		setMenuItems([
			{
				id: 'wiki-toggle',
				label: active ? t`取消 Wiki 协作` : t`设为 Wiki 协作楼`,
				disabled: busy,
				onAction: toggle,
			},
		])
	}, [available, active, busy, toggle, setMenuItems, t])

	return (
		<>
			<ConfirmDialog
				isOpen={confirmDisable}
				onOpenChange={setConfirmDisable}
				title={t`取消 Wiki 协作？`}
				body={t`取消后其他成员将无法继续直接编辑此主楼内容。`}
				confirmLabel={t`取消协作`}
				confirmTone="secondary"
				onConfirm={submitToggle}
			/>
			<ErrorDialog
				isOpen={errorOpen}
				onClose={() => setDismissedError(errorData)}
				title={<Trans>无法切换 Wiki 协作</Trans>}
				error={error}
			/>
		</>
	)
}
