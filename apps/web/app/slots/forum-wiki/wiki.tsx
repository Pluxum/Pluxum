import type { PostDto, ThreadDto } from '@pluxum/domain'
import { AlertDialog } from '@heroui/react'
import { BookOpen } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useFetcher, useRouteLoaderData } from 'react-router'
import { Trans, useLingui } from '@lingui/react/macro'

import { Button } from '../../components/ui/button'
import { FormError, MetaItem, MetaList, Tag } from '../../components/ui/display'
import { KeyboardScope } from '../../components/ui/keyboard-scope'
import { ConfirmDialog } from '../../components/ui/overlay'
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
	const fetcher = useFetcher<ExtActionResult>()
	const { submit } = fetcher
	const active = isWikiEntity(post)

	const available =
		context !== null &&
		post.number === 1 &&
		!post.deleted &&
		viewer !== null &&
		(context.thread.author.id === viewer.id || context.can.moderate)

	const busy = fetcher.state !== 'idle'
	const errorData = fetcher.state === 'idle' && fetcher.data?.ok === false ? fetcher.data : null
	const error = errorData?.error
	const [dismissedError, setDismissedError] = useState<ExtActionResult | null>(null)
	const [confirmDisable, setConfirmDisable] = useState(false)
	const errorOpen = error !== undefined && dismissedError !== errorData

	const submitToggle = useCallback(() => {
		void submit(JSON.stringify({ postId: post.id, enabled: !active }), {
			method: 'post',
			action: `/ext/${EXT_ID}/toggle`,
			encType: 'application/json',
		})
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
			{errorOpen && (
				<AlertDialog
					isOpen
					onOpenChange={(next) => {
						if (!next) setDismissedError(errorData)
					}}
				>
					<AlertDialog.Backdrop isKeyboardDismissDisabled={false}>
						<AlertDialog.Container size="sm">
							<AlertDialog.Dialog>
								<KeyboardScope>
									<AlertDialog.Header>
										<AlertDialog.Heading className="text-ink-strong text-heading font-bold">
											<Trans>无法切换 Wiki 协作</Trans>
										</AlertDialog.Heading>
									</AlertDialog.Header>
									<AlertDialog.Body>
										<FormError message={error} />
									</AlertDialog.Body>
									<AlertDialog.Footer className="flex justify-end">
										<Button tone="primary" onPress={() => setDismissedError(errorData)}>
											<Trans>知道了</Trans>
										</Button>
									</AlertDialog.Footer>
								</KeyboardScope>
							</AlertDialog.Dialog>
						</AlertDialog.Container>
					</AlertDialog.Backdrop>
				</AlertDialog>
			)}
		</>
	)
}
