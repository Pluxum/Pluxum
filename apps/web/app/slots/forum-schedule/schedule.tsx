import type { PostDto, ThreadDto } from '@pluxum/domain'
import { Modal } from '@heroui/react'
import { t as tm } from '@lingui/core/macro'
import { Bell, BellOff, CalendarClock, Lock, Trash2, Unlock } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useFetcher, useRouteLoaderData } from 'react-router'
import { Trans, useLingui } from '@lingui/react/macro'

import { Button } from '../../components/ui/button'
import {
	FormError,
	MetaItem,
	MetaList,
	Panel,
	SectionLabel,
	Tag,
	Timestamp,
} from '../../components/ui/display'
import { KeyboardScope } from '../../components/ui/keyboard-scope'
import { ConfirmDialog } from '../../components/ui/overlay'
import { apiErrorTextOfBody } from '../../lib/api-errors'
import { useComposerOptions } from '../../lib/composer-options'
import { getForumJson } from '../../lib/query'
import type { loader as rootLoader } from '../../root'
import type { ExtActionResult } from '../../routes/ext-action'
import type { SlotProps } from '../slots'

const EXT_ID = 'forum-schedule'

type CapsuleData = Readonly<{
	unlockAt: string
	unlocked: boolean
	subscriberCount: number
	subscribed: boolean
}>

type ScheduledItem = Readonly<{
	id: string
	kind: string
	title: string | null
	body: string
	scheduledAt: string
	status: string
}>

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null
}

function capsuleOf(entity: ThreadDto | PostDto): CapsuleData | null {
	const value = entity.ext[EXT_ID]
	if (!record(value)) return null
	if (
		typeof value.unlockAt !== 'string' ||
		typeof value.unlocked !== 'boolean' ||
		typeof value.subscriberCount !== 'number' ||
		typeof value.subscribed !== 'boolean'
	) {
		return null
	}
	return {
		unlockAt: value.unlockAt,
		unlocked: value.unlocked,
		subscriberCount: value.subscriberCount,
		subscribed: value.subscribed,
	}
}

function parseScheduledList(raw: unknown): ScheduledItem[] {
	if (!record(raw) || !Array.isArray(raw.items)) return []
	return raw.items.flatMap((entry: unknown) =>
		record(entry) &&
		typeof entry.id === 'string' &&
		typeof entry.kind === 'string' &&
		(entry.title === null || typeof entry.title === 'string') &&
		typeof entry.body === 'string' &&
		typeof entry.scheduledAt === 'string' &&
		typeof entry.status === 'string'
			? [
					{
						id: entry.id,
						kind: entry.kind,
						title: entry.title,
						body: entry.body,
						scheduledAt: entry.scheduledAt,
						status: entry.status,
					},
				]
			: [],
	)
}

const pad2 = (n: number) => String(n).padStart(2, '0')

function defaultFutureInput(): string {
	const future = new Date(Date.now() + 2 * 3_600_000)
	return `${future.getFullYear()}-${pad2(future.getMonth() + 1)}-${pad2(future.getDate())}T${pad2(future.getHours())}:${pad2(future.getMinutes())}`
}

/** `thread.badges`: "时间胶囊" / "已解封" tag on capsule threads. */
export function CapsuleBadge({ thread, tagClassName }: SlotProps['thread.badges']) {
	const capsule = capsuleOf(thread)
	if (capsule === null) return null
	return (
		<Tag
			tone={capsule.unlocked ? 'success' : 'warning'}
			icon={capsule.unlocked ? Unlock : Lock}
			className={tagClassName}
		>
			{capsule.unlocked ? <Trans>胶囊已解封</Trans> : <Trans>时间胶囊</Trans>}
		</Tag>
	)
}

/** `post.footer`: seal countdown and unlock reminder toggle for locked capsules. */
export function CapsuleFooter({ post }: SlotProps['post.footer']) {
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer?.user ?? null
	const fetcher = useFetcher<ExtActionResult>()
	const capsule = capsuleOf(post)
	if (post.number !== 1 || capsule === null || capsule.unlocked) return null

	const toggleSubscribe = () => {
		void fetcher.submit(JSON.stringify({ postId: post.id }), {
			method: 'post',
			action: `/ext/${EXT_ID}/${capsule.subscribed ? 'unsubscribe' : 'subscribe'}`,
			encType: 'application/json',
		})
	}

	const count = capsule.subscriberCount
	const error =
		fetcher.state === 'idle' && fetcher.data?.ok === false ? fetcher.data.error : undefined
	return (
		<div className="px-4 pb-3 lg:px-5">
			<div className="border-line bg-control/50 flex flex-col gap-2 rounded-[2px] border px-3 py-2 text-meta">
				<FormError message={error} />
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div className="text-ink flex items-center gap-1.5">
						<Lock aria-hidden size={13} className="text-warning shrink-0" />
						<MetaList className="flex-wrap gap-y-0.5">
							<MetaItem tone="primary">
								<Trans>封存中</Trans>
							</MetaItem>
							<MetaItem>
								<Trans>
									将于 <Timestamp iso={capsule.unlockAt} /> 解封
								</Trans>
							</MetaItem>
							<MetaItem tone="tertiary">
								<Trans>{count} 人已订阅</Trans>
							</MetaItem>
						</MetaList>
					</div>
					{viewer !== null && (
						<Button
							size="sm"
							tone={capsule.subscribed ? 'ghost' : 'secondary'}
							isPending={fetcher.state !== 'idle'}
							onPress={toggleSubscribe}
						>
							{capsule.subscribed ? (
								<>
									<BellOff aria-hidden />
									<Trans>取消提醒</Trans>
								</>
							) : (
								<>
									<Bell aria-hidden />
									<Trans>解封提醒我</Trans>
								</>
							)}
						</Button>
					)}
				</div>
			</div>
		</div>
	)
}

/** `composer.toolbar`: lets an opening post choose scheduled publish or sealed time capsule. */
export function ScheduleToolbarButton({ opening, openingKind }: SlotProps['composer.toolbar']) {
	const { t } = useLingui()
	const options = useComposerOptions()
	const [open, setOpen] = useState(false)
	const [mode, setMode] = useState<'none' | 'scheduled' | 'capsule'>('none')
	const [draftMode, setDraftMode] = useState<'scheduled' | 'capsule'>('scheduled')
	const [localValue, setLocalValue] = useState('')
	const [isoValue, setIsoValue] = useState('')
	const [error, setError] = useState<string | undefined>(undefined)

	if (!opening || openingKind === 'note') return null

	const hasConflictingFeature = options.hasPoll || options.hasBounty || options.hasLive

	const openPicker = () => {
		if (localValue === '') setLocalValue(defaultFutureInput())
		setDraftMode(mode === 'none' ? 'scheduled' : mode)
		setError(undefined)
		setOpen(true)
	}

	const apply = (event: React.FormEvent) => {
		event.preventDefault()
		const date = new Date(localValue)
		if (localValue.trim() === '' || Number.isNaN(date.getTime()) || date.getTime() <= Date.now()) {
			setError(t`请选择未来的有效时间`)
			return
		}
		setMode(draftMode)
		options.setScheduleMode(draftMode)
		setIsoValue(date.toISOString())
		setError(undefined)
		setOpen(false)
	}

	const clear = () => {
		setMode('none')
		options.setScheduleMode('none')
		setIsoValue('')
		setError(undefined)
		setOpen(false)
	}

	const active = !hasConflictingFeature && mode !== 'none' && isoValue !== ''
	const scheduleAt = active && mode === 'scheduled' ? isoValue : ''
	const capsuleUnlockAt = active && mode === 'capsule' ? isoValue : ''

	return (
		<>
			<input type="hidden" name="scheduleAt" value={scheduleAt} />
			<input type="hidden" name="capsuleUnlockAt" value={capsuleUnlockAt} />
			<button
				type="button"
				aria-pressed={active}
				disabled={hasConflictingFeature}
				title={
					hasConflictingFeature ? t`已附加投票、悬赏或现场模式时不可设为定时或胶囊` : undefined
				}
				onClick={openPicker}
				className={`button button--ghost button--sm disabled:opacity-50 ${active ? 'composer-tool--active' : 'text-ink-weak'}`}
			>
				<CalendarClock aria-hidden />
				{mode === 'scheduled' && active ? (
					<Trans>已设定时</Trans>
				) : mode === 'capsule' && active ? (
					<Trans>已设时间胶囊</Trans>
				) : (
					<Trans>定时 / 胶囊</Trans>
				)}
			</button>

			<Modal isOpen={open} onOpenChange={setOpen}>
				<Modal.Backdrop isKeyboardDismissDisabled={false}>
					<Modal.Container size="sm">
						<Modal.Dialog>
							<KeyboardScope>
								<form onSubmit={apply} className="flex flex-col gap-3">
									<Modal.Header>
										<Modal.Heading className="text-ink-strong text-heading font-bold">
											<Trans>定时发布 / 时间胶囊</Trans>
										</Modal.Heading>
									</Modal.Header>
									<Modal.Body className="flex flex-col gap-3">
										<FormError message={error} />
										<div
											role="radiogroup"
											aria-label={t`发布模式`}
											onKeyDown={(event) => {
												if (
													event.key === 'ArrowLeft' ||
													event.key === 'ArrowUp' ||
													event.key === 'ArrowRight' ||
													event.key === 'ArrowDown'
												) {
													event.preventDefault()
													setDraftMode((cur) => (cur === 'scheduled' ? 'capsule' : 'scheduled'))
												}
											}}
											className="border-line bg-page inline-flex self-start rounded-[2px] border p-0.5 text-meta"
										>
											<button
												type="button"
												role="radio"
												aria-checked={draftMode === 'scheduled'}
												onClick={() => setDraftMode('scheduled')}
												className={`h-control-sm inline-flex cursor-pointer items-center rounded-[2px] px-3 transition-colors ${
													draftMode === 'scheduled'
														? 'bg-selected text-ink-strong font-bold'
														: 'text-ink-weak hover:bg-hover hover:text-ink-strong'
												}`}
											>
												<Trans>定时发布</Trans>
											</button>
											<button
												type="button"
												role="radio"
												aria-checked={draftMode === 'capsule'}
												onClick={() => setDraftMode('capsule')}
												className={`h-control-sm inline-flex cursor-pointer items-center rounded-[2px] px-3 transition-colors ${
													draftMode === 'capsule'
														? 'bg-selected text-ink-strong font-bold'
														: 'text-ink-weak hover:bg-hover hover:text-ink-strong'
												}`}
											>
												<Trans>时间胶囊</Trans>
											</button>
										</div>
										<label className="flex flex-col gap-1">
											<span className="label">
												<Trans>目标时间</Trans>
											</span>
											<input
												type="datetime-local"
												value={localValue}
												onChange={(e) => {
													setLocalValue(e.target.value)
													setError(undefined)
												}}
												aria-label={t`选择发布或解封时间`}
												className="input w-full"
											/>
										</label>
										<p className="text-ink-weak text-meta">
											{draftMode === 'scheduled' ? (
												<Trans>「定时发布」到时间后才会自动发出主题，此前仅自己可见。</Trans>
											) : (
												<Trans>「时间胶囊」立即建立主题但严格封存正文，直到到期自动解封。</Trans>
											)}
										</p>
									</Modal.Body>
									<Modal.Footer className="flex items-center justify-end gap-2">
										{active && (
											<Button
												tone="ghost"
												className="mr-auto text-[color-mix(in_srgb,var(--c-danger)_55%,var(--c-text-strong))]"
												onPress={clear}
											>
												<Trans>清除设置</Trans>
											</Button>
										)}
										<Button tone="ghost" onPress={() => setOpen(false)}>
											<Trans>取消</Trans>
										</Button>
										<Button tone="primary" type="submit">
											<Trans>确定</Trans>
										</Button>
									</Modal.Footer>
								</form>
							</KeyboardScope>
						</Modal.Dialog>
					</Modal.Container>
				</Modal.Backdrop>
			</Modal>
		</>
	)
}

/** `user.profile.tabs` (own profile): lists scheduled posts with cancellation support. */
export function ScheduleTab({ profile }: SlotProps['user.profile.tabs']) {
	const { t, i18n } = useLingui()
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer
	const isSelf = viewer?.user?.id === profile.user.id
	const queryClient = useQueryClient()
	const [confirmingItem, setConfirmingItem] = useState<ScheduledItem | null>(null)

	const listQuery = useQuery({
		queryKey: [EXT_ID, 'mine'],
		enabled: isSelf,
		queryFn: async ({ signal }) =>
			parseScheduledList(await getForumJson(`/ext/${EXT_ID}/mine`, signal)),
	})

	const cancelMutation = useMutation({
		mutationFn: async (id: string) => {
			const res = await fetch(`/api/forum/ext/${EXT_ID}/cancel`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', accept: 'application/json' },
				credentials: 'same-origin',
				body: JSON.stringify({ id }),
			})
			if (!res.ok) {
				const body: unknown = await res.json().catch(() => null)
				throw new Error(apiErrorTextOfBody(i18n, body) ?? tm(i18n)`操作失败，请重试`)
			}
		},
		onSuccess: () => {
			setConfirmingItem(null)
			void queryClient.invalidateQueries({ queryKey: [EXT_ID, 'mine'] })
		},
	})

	if (!isSelf) return null
	if (listQuery.isError) {
		return (
			<section aria-labelledby="schedule-heading">
				<SectionLabel>
					<span id="schedule-heading">
						<Trans>待发布的定时内容</Trans>
					</span>
				</SectionLabel>
				<Panel className="flex flex-col gap-3 px-4 py-3">
					<FormError message={t`定时内容列表加载失败`} />
					<Button
						size="sm"
						tone="secondary"
						className="self-start"
						onPress={() => void listQuery.refetch()}
					>
						<Trans>重试</Trans>
					</Button>
				</Panel>
			</section>
		)
	}

	const pending = (listQuery.data ?? []).filter((item) => item.status === 'pending')
	if (pending.length === 0) return null

	const confirmingTitle = confirmingItem ? confirmingItem.title || t`定时回复` : ''
	const cancelError =
		cancelMutation.error instanceof Error ? cancelMutation.error.message : undefined

	return (
		<section aria-labelledby="schedule-heading">
			<SectionLabel>
				<span id="schedule-heading">
					<Trans>待发布的定时内容</Trans>
				</span>
			</SectionLabel>
			<Panel className="divide-y divide-line-soft">
				{pending.map((item) => (
					<div key={item.id} className="flex items-center justify-between gap-3 px-4 py-3 text-ui">
						<div className="min-w-0 flex-1">
							<p className="text-ink-strong truncate font-bold">{item.title || t`定时回复`}</p>
							<p className="text-ink-weak text-meta">
								<Trans>预计发布：</Trans>
								<Timestamp iso={item.scheduledAt} />
							</p>
						</div>
						<Button
							size="sm"
							tone="ghost"
							className="text-[color-mix(in_srgb,var(--c-danger)_55%,var(--c-text-strong))]"
							isPending={cancelMutation.isPending && confirmingItem?.id === item.id}
							onPress={() => {
								cancelMutation.reset()
								setConfirmingItem(item)
							}}
						>
							<Trash2 aria-hidden />
							<Trans>取消</Trans>
						</Button>
					</div>
				))}
			</Panel>
			<ConfirmDialog
				isOpen={confirmingItem !== null}
				onOpenChange={(open) => {
					if (!open && !cancelMutation.isPending) setConfirmingItem(null)
				}}
				title={t`取消待发布的「${confirmingTitle}」？`}
				body={t`取消后该定时内容将被移除且不会自动发布，无法恢复。`}
				confirmLabel={t`确认取消`}
				isPending={cancelMutation.isPending}
				error={cancelError}
				onConfirm={async () => {
					if (confirmingItem !== null) await cancelMutation.mutateAsync(confirmingItem.id)
				}}
			/>
		</section>
	)
}
