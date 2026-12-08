import type { PostDto, ThreadDto } from '@pluxum/domain'
import { AlertDialog } from '@heroui/react'
import { CircleCheck } from 'lucide-react'
import { useHotkey } from '@tanstack/react-hotkeys'
import { useCallback, useEffect, useState } from 'react'
import { Link, useFetcher, useRouteLoaderData } from 'react-router'
import { Trans, useLingui } from '@lingui/react/macro'

import { Button } from '../../components/ui/button'
import { FormError, MetaItem, MetaList, Tag } from '../../components/ui/display'
import { KeyboardScope } from '../../components/ui/keyboard-scope'
import { ConfirmDialog } from '../../components/ui/overlay'
import { appHotkeys } from '../../lib/hotkeys'
import { useIsTargetPost } from '../../lib/target-post'
import { useThreadContext } from '../../lib/thread-context'
import type { loader as rootLoader } from '../../root'
import type { ExtActionResult } from '../../routes/ext-action'
import type { SlotProps } from '../slots'

const EXT_ID = 'forum-solved'

type Solution = Readonly<{
	postId: string
	floor: number
	excerpt: string
	author: Readonly<{ displayName: string }> | null
}>

/** A thread's answer. Plugin data crosses the API untyped, so its shape is checked here. */
function solutionOf(thread: ThreadDto): Solution | null {
	const value = thread.ext[EXT_ID]
	if (typeof value !== 'object' || value === null) return null
	if (!('postId' in value && 'floor' in value && 'excerpt' in value && 'author' in value)) {
		return null
	}
	const { postId, floor, excerpt, author } = value
	if (typeof postId !== 'string' || typeof floor !== 'number' || typeof excerpt !== 'string') {
		return null
	}
	const named =
		typeof author === 'object' &&
		author !== null &&
		'displayName' in author &&
		typeof author.displayName === 'string'
			? { displayName: author.displayName }
			: null
	return { postId, floor, excerpt, author: named }
}

function isAccepted(post: PostDto): boolean {
	const value = post.ext[EXT_ID]
	return (
		typeof value === 'object' && value !== null && 'accepted' in value && value.accepted === true
	)
}

/** `thread.badges`: 「已解决」 on a topic with an accepted answer. */
export function SolvedBadge({ thread, tagClassName }: SlotProps['thread.badges']) {
	if (solutionOf(thread) === null) return null
	return (
		<Tag tone="success" icon={CircleCheck} className={tagClassName}>
			<Trans>已解决</Trans>
		</Tag>
	)
}

/** `post.footer`: marks the accepted answer. */
export function AcceptedMark({ post }: { post: PostDto }) {
	if (!isAccepted(post)) return null
	return (
		<p className="px-4 pb-3 lg:px-5">
			<Tag tone="success" icon={CircleCheck}>
				<Trans>已采纳的答案</Trans>
			</Tag>
		</p>
	)
}

/** `post.after`: under the opening post, the accepted answer's opening words and a way to it. */
export function SolutionPin({ post, thread }: SlotProps['post.after']) {
	const { t } = useLingui()
	const solution = solutionOf(thread)
	if (post.number !== 1 || solution === null) return null
	return (
		<li className="max-lg:border-line-soft max-lg:border-b">
			<Link
				to={{ search: `?floor=${solution.floor}` }}
				preventScrollReset
				className="border-success bg-panel hover:bg-hover flex flex-col gap-1 border-l-2 px-4 py-3 transition-colors lg:rounded-[2px] lg:px-5"
			>
				<MetaList as="span" className="text-ink-weak flex-wrap text-meta">
					<span className="text-success flex items-center gap-1 font-bold">
						<CircleCheck aria-hidden size={14} />
						<Trans>已采纳的答案</Trans>
					</span>
					<MetaItem tone="primary">{solution.author?.displayName ?? t`一位成员`}</MetaItem>
					<MetaItem tone="tertiary">#{solution.floor}</MetaItem>
				</MetaList>
				{solution.excerpt !== '' && (
					<span className="text-ink line-clamp-2 break-words">{solution.excerpt}</span>
				)}
			</Link>
		</li>
	)
}

function openBountyAmountOf(thread: ThreadDto): number | null {
	const value = thread.ext['forum-bounty']
	if (typeof value !== 'object' || value === null) return null
	if (
		'status' in value &&
		value.status === 'open' &&
		'amount' in value &&
		typeof value.amount === 'number' &&
		value.amount > 0
	) {
		return value.amount
	}
	return null
}

/**
 * `post.actions`: 「采纳为答案」 / 「取消采纳」 in a reply's menu, for the topic's author and for
 * moderators. Notes and the opening post have no such item.
 */
export function AcceptAction({ post, setMenuItems }: SlotProps['post.actions']) {
	const { t } = useLingui()
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer
	const context = useThreadContext()
	const fetcher = useFetcher<ExtActionResult>()
	const { submit } = fetcher
	const [confirmBounty, setConfirmBounty] = useState(false)
	const [dismissedError, setDismissedError] = useState<ExtActionResult | null>(null)
	const accepted = isAccepted(post)
	const userId = viewer?.user?.id
	const available =
		context !== null &&
		context.thread.kind === 'topic' &&
		post.number !== 1 &&
		!post.deleted &&
		userId !== undefined &&
		(userId === context.thread.author.id || context.can.moderate)
	const openBounty =
		context !== null && !accepted && post.author.id !== context.thread.author.id
			? openBountyAmountOf(context.thread)
			: null
	const busy = fetcher.state !== 'idle'
	const errorData = fetcher.state === 'idle' && fetcher.data?.ok === false ? fetcher.data : null
	const error = errorData?.error

	const [wasBusy, setWasBusy] = useState(false)
	if (busy && !wasBusy) {
		setWasBusy(true)
	} else if (!busy && wasBusy) {
		setWasBusy(false)
		if (fetcher.data?.ok === true && confirmBounty) setConfirmBounty(false)
	}

	const executeToggle = useCallback(
		() =>
			void submit(
				{ postId: post.id, on: !accepted },
				{ method: 'post', action: `/ext/${EXT_ID}/accept`, encType: 'application/json' },
			),
		[submit, post.id, accepted],
	)

	const requestToggle = useCallback(() => {
		if (openBounty !== null) {
			setConfirmBounty(true)
			return
		}
		executeToggle()
	}, [openBounty, executeToggle])

	// A accepts (or un-accepts) the floor under the pointer, as the menu item does.
	const target = useIsTargetPost(post.number)
	useHotkey(appHotkeys['post.accept'], requestToggle, {
		enabled: available && target && !busy && !confirmBounty,
		conflictBehavior: 'allow',
	})

	useEffect(() => {
		if (!available) {
			setMenuItems([])
			return
		}
		setMenuItems([
			{
				id: 'accept',
				label: accepted ? t`取消采纳` : t`采纳为答案`,
				group: 'primary',
				disabled: busy,
				onAction: requestToggle,
			},
		])
	}, [available, accepted, busy, requestToggle, setMenuItems, t])

	const bountyAmount = openBounty ?? 0
	const authorName = post.author.displayName
	const floorNumber = post.number
	const errorOpen = !confirmBounty && error !== undefined && dismissedError !== errorData

	return (
		<>
			<ConfirmDialog
				isOpen={confirmBounty}
				onOpenChange={setConfirmBounty}
				title={t`采纳回答并发放 ${bountyAmount} 积分悬赏？`}
				body={t`采纳 #${floorNumber} 楼（${authorName}）为最佳答案后，托管的 ${bountyAmount} 积分将立即发放给答主，操作不可撤回。`}
				confirmLabel={t`确认采纳并发奖`}
				confirmTone="primary"
				isPending={busy}
				error={error}
				onConfirm={executeToggle}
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
											<Trans>采纳操作未成功</Trans>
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
