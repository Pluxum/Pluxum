import type { PostDto, ThreadDto } from '@pluxum/domain'
import { Modal } from '@heroui/react'
import { Bell, BellOff, CalendarClock, Lock, Trash2, Unlock } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useFetcher, useRouteLoaderData } from 'react-router'
import { Trans, useLingui } from '@lingui/react/macro'

import { Button, type ButtonTone } from '../../components/ui/button'
import { Panel, SectionLabel, Tag, Timestamp } from '../../components/ui/display'
import { KeyboardScope } from '../../components/ui/keyboard-scope'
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
	return (
		<div className="px-4 pb-3 lg:px-5">
			<div className="border-line bg-control/50 flex flex-wrap items-center justify-between gap-2 rounded-[2px] border px-3 py-2 text-meta">
				<span className="text-ink flex items-center gap-1.5">
					<Lock aria-hidden size={13} className="text-warning" />
					<Trans>
						封存中 · 将于 <Timestamp iso={capsule.unlockAt} /> 解封
					</Trans>
					<span className="text-ink-weak tabular-nums">({count} 人关注)</span>
				</span>
				{viewer !== null && (
					<Button
						size="sm"
						tone={capsule.subscribed ? 'secondary' : 'primary'}
						isPending={fetcher.state !== 'idle'}
						onPress={toggleSubscribe}
					>
						{capsule.subscribed ? (
							<>
								<BellOff aria-hidden size={13} />
								<Trans>取消提醒</Trans>
							</>
						) : (
							<>
								<Bell aria-hidden size={13} />
								<Trans>解封提醒我</Trans>
							</>
						)}
					</Button>
				)}
			</div>
		</div>
	)
}

/** `composer.toolbar`: lets an opening post choose scheduled publish or sealed time capsule. */
export function ScheduleToolbarButton({ opening }: SlotProps['composer.toolbar']) {
	const { t } = useLingui()
	const [open, setOpen] = useState(false)
	const [mode, setMode] = useState<'none' | 'scheduled' | 'capsule'>('none')
	const [localValue, setLocalValue] = useState('')
	const [isoValue, setIsoValue] = useState('')

	if (!opening) return null

	const openPicker = () => {
		if (localValue === '') setLocalValue(defaultFutureInput())
		setOpen(true)
	}

	const apply = (nextMode: 'scheduled' | 'capsule') => {
		const date = new Date(localValue)
		if (Number.isNaN(date.getTime())) return
		setMode(nextMode)
		setIsoValue(date.toISOString())
		setOpen(false)
	}

	const clear = () => {
		setMode('none')
		setIsoValue('')
		setOpen(false)
	}

	const active = mode !== 'none' && isoValue !== ''
	const tone: ButtonTone = active ? 'primary' : 'ghost'
	const scheduleAt = mode === 'scheduled' ? isoValue : ''
	const capsuleUnlockAt = mode === 'capsule' ? isoValue : ''

	return (
		<>
			<input type="hidden" name="scheduleAt" value={scheduleAt} />
			<input type="hidden" name="capsuleUnlockAt" value={capsuleUnlockAt} />
			<Button size="sm" tone={tone} onPress={openPicker}>
				<CalendarClock aria-hidden size={14} />
				{mode === 'scheduled' && active ? (
					<Trans>已设定时</Trans>
				) : mode === 'capsule' && active ? (
					<Trans>已设时间胶囊</Trans>
				) : (
					<Trans>定时 / 胶囊</Trans>
				)}
			</Button>

			<Modal isOpen={open} onOpenChange={setOpen}>
				<Modal.Backdrop isKeyboardDismissDisabled={false}>
					<Modal.Container size="sm">
						<Modal.Dialog>
							<KeyboardScope>
								<Modal.Header>
									<Modal.Heading className="text-ink-strong text-heading font-bold">
										<Trans>定时发布 / 时间胶囊</Trans>
									</Modal.Heading>
								</Modal.Header>
								<Modal.Body className="flex flex-col gap-3">
									<label className="flex flex-col gap-1">
										<span className="label">
											<Trans>目标时间</Trans>
										</span>
										<input
											type="datetime-local"
											value={localValue}
											onChange={(e) => setLocalValue(e.target.value)}
											aria-label={t`选择发布或解封时间`}
											className="border-line bg-page text-ink-strong h-control rounded-[2px] border px-2.5 text-ui outline-none focus:border-accent"
										/>
									</label>
									<p className="text-ink-weak text-meta">
										<Trans>
											「定时发布」到时间后才会发出主题；「时间胶囊」立即建立主题但严格封存正文直至到期解封。
										</Trans>
									</p>
								</Modal.Body>
								<Modal.Footer className="flex flex-wrap justify-between gap-2">
									{active ? (
										<Button tone="ghost" size="sm" onPress={clear}>
											<Trans>清除设置</Trans>
										</Button>
									) : (
										<Button tone="ghost" size="sm" onPress={() => setOpen(false)}>
											<Trans>取消</Trans>
										</Button>
									)}
									<div className="flex gap-2">
										<Button tone="secondary" size="sm" onPress={() => apply('scheduled')}>
											<Trans>设为定时</Trans>
										</Button>
										<Button tone="primary" size="sm" onPress={() => apply('capsule')}>
											<Trans>设为胶囊</Trans>
										</Button>
									</div>
								</Modal.Footer>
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
	const { t } = useLingui()
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer
	const isSelf = viewer?.user?.id === profile.user.id
	const queryClient = useQueryClient()

	const listQuery = useQuery({
		queryKey: [EXT_ID, 'mine'],
		enabled: isSelf,
		queryFn: async ({ signal }) =>
			parseScheduledList(await getForumJson(`/ext/${EXT_ID}/mine`, signal)),
	})

	const cancelMutation = useMutation({
		mutationFn: async (id: string) => {
			await fetch(`/api/forum/ext/${EXT_ID}/cancel`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', accept: 'application/json' },
				credentials: 'same-origin',
				body: JSON.stringify({ id }),
			})
		},
		onSuccess: () => void queryClient.invalidateQueries({ queryKey: [EXT_ID, 'mine'] }),
	})

	const pending = (listQuery.data ?? []).filter((item) => item.status === 'pending')
	if (!isSelf || pending.length === 0) return null

	return (
		<section className="mt-4">
			<SectionLabel>
				<Trans>待发布的定时内容</Trans>
			</SectionLabel>
			<Panel className="mt-2 divide-y divide-line-soft">
				{pending.map((item) => (
					<div key={item.id} className="flex items-center justify-between gap-3 px-4 py-3 text-ui">
						<div className="min-w-0 flex-1">
							<p className="text-ink-strong truncate font-medium">{item.title || t`定时回复`}</p>
							<p className="text-ink-weak text-meta">
								<Trans>预计发布：</Trans>
								<Timestamp iso={item.scheduledAt} />
							</p>
						</div>
						<Button
							size="sm"
							tone="ghost"
							isPending={cancelMutation.isPending}
							onPress={() => cancelMutation.mutate(item.id)}
						>
							<Trash2 aria-hidden size={13} />
							<Trans>取消</Trans>
						</Button>
					</div>
				))}
			</Panel>
		</section>
	)
}
