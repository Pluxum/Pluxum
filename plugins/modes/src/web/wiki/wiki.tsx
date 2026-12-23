import { isRecord, type PostDto, type ThreadDto } from '@pluxum/domain'
import { BookOpen } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useRevalidator } from 'react-router'
import { Trans, useLingui } from '@lingui/react/macro'

import { useExtAction, useThread, useViewer } from '@pluxum/sdk/web'
import {
	ConfirmDialog,
	ErrorDialog,
	MetaItem,
	MetaList,
	postExtJson,
	Tag,
	type MenuItem,
} from '@pluxum/ui'

const EXT_ID = 'forum-wiki'

function isWikiEntity(entity: ThreadDto | PostDto): boolean {
	const value = entity.ext[EXT_ID]
	return isRecord(value) && value.wiki === true
}

/** `thread.badges`: "Wiki" tag on threads whose opening post allows collaborative edits. */
export function WikiBadge({ thread, tagClassName }: { thread: ThreadDto; tagClassName?: string }) {
	if (!isWikiEntity(thread)) return null
	return (
		<Tag icon={BookOpen} className={tagClassName}>
			<Trans>Wiki</Trans>
		</Tag>
	)
}

/** `post.footer`: subtle collaboration hint on Wiki opening posts. */
export function WikiFooter({ post }: { post: PostDto }) {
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
export function WikiAction({
	post,
	setMenuItems,
}: {
	post: PostDto
	setMenuItems: (items: readonly MenuItem[]) => void
}) {
	const { t, i18n } = useLingui()
	const revalidator = useRevalidator()
	const viewer = useViewer()?.user ?? null
	const context = useThread()
	const action = useExtAction(EXT_ID)
	const { submit, busy, error, data } = action
	// While an error shows, `data` is the failed result: it is what a dismissal is remembered by.
	const errorData = error === undefined ? null : data
	const active = isWikiEntity(post)

	const available =
		context !== null &&
		post.number === 1 &&
		!post.deleted &&
		viewer !== null &&
		(context.thread.author.id === viewer.id || context.can.moderate)

	const [dismissedError, setDismissedError] = useState<unknown>(null)
	const [confirmDisable, setConfirmDisable] = useState(false)
	const errorOpen = error !== undefined && dismissedError !== errorData

	const submitDisableAsync = useCallback(async () => {
		await postExtJson(EXT_ID, 'toggle', { postId: post.id, enabled: false }, { i18n })
		await revalidator.revalidate()
	}, [post.id, i18n, revalidator])

	const toggle = useCallback(() => {
		if (active) {
			setConfirmDisable(true)
			return
		}
		submit('toggle', { postId: post.id, enabled: true })
	}, [active, submit, post.id])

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
				onConfirm={submitDisableAsync}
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
