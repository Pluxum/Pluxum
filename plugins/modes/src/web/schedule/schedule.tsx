import { isRecord, type PostDto, type ThreadDto, type UserProfileDto } from '@pluxum/domain'
import { Bell, BellOff, CalendarClock, FileInput, Lock, Trash2, Unlock } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'

import { useComposerOptions, useExtAction, useExtensionRunning, useViewer } from '@pluxum/sdk/web'
import {
	Button,
	EmptyState,
	FormError,
	MetaItem,
	MetaList,
	Panel,
	SectionLabel,
	Tag,
	Timestamp,
	ConfirmDialog,
	DialogModal,
	getForumJson,
	postExtJson,
	apiErrorText,
} from '@pluxum/ui'

const EXT_ID = 'forum-schedule'

type CapsuleData = Readonly<{
	unlockAt: string
	unlocked: boolean
	subscriberCount: number
	subscribed: boolean
	failed: boolean
	/** Sent to the author of a failed capsule only. */
	sealedBody: string | null
}>

type ScheduledItem = Readonly<{
	id: string
	kind: string
	threadId: string | null
	title: string | null
	body: string
	scheduledAt: string
	status: string
	error: Readonly<{
		message: string
		key?: string
		params?: Record<string, string | number>
	}> | null
}>

function capsuleOf(entity: ThreadDto | PostDto): CapsuleData | null {
	const value = entity.ext[EXT_ID]
	if (!isRecord(value)) return null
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
		failed: value.failed === true,
		sealedBody: typeof value.sealedBody === 'string' ? value.sealedBody : null,
	}
}

function parseItemError(value: unknown): ScheduledItem['error'] {
	if (!isRecord(value) || typeof value.message !== 'string') return null
	const params = isRecord(value.params)
		? Object.fromEntries(
				Object.entries(value.params).flatMap(([key, entry]) =>
					typeof entry === 'string' || typeof entry === 'number' ? [[key, entry] as const] : [],
				),
			)
		: undefined
	return {
		message: value.message,
		...(typeof value.key === 'string' ? { key: value.key } : {}),
		...(params ? { params } : {}),
	}
}

function parseScheduledList(raw: unknown): ScheduledItem[] {
	if (!isRecord(raw) || !Array.isArray(raw.items)) return []
	return raw.items.flatMap((entry: unknown) =>
		isRecord(entry) &&
		typeof entry.id === 'string' &&
		typeof entry.kind === 'string' &&
		(entry.threadId === null || typeof entry.threadId === 'string') &&
		(entry.title === null || typeof entry.title === 'string') &&
		typeof entry.body === 'string' &&
		typeof entry.scheduledAt === 'string' &&
		typeof entry.status === 'string'
			? [
					{
						id: entry.id,
						kind: entry.kind,
						threadId: entry.threadId,
						title: entry.title,
						body: entry.body,
						scheduledAt: entry.scheduledAt,
						status: entry.status,
						error: parseItemError(entry.error),
					},
				]
			: [],
	)
}

const pad2 = (n: number) => String(n).padStart(2, '0')

/** The zone a `datetime-local` value is read in: the browser's, named with its current offset. */
function browserZone(): string {
	const minutes = -new Date().getTimezoneOffset()
	const sign = minutes < 0 ? '-' : '+'
	const abs = Math.abs(minutes)
	const offset = `UTC${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`
	return `${Intl.DateTimeFormat().resolvedOptions().timeZone} ${offset}`
}

function shortTime(iso: string): string {
	return new Date(iso).toLocaleString(undefined, {
		month: 'numeric',
		day: 'numeric',
		hour: '2-digit',
		minute: '2-digit',
	})
}

/** The draft boxes a queued post goes back into. */
function draftsOf(item: ScheduledItem): ReadonlyArray<Readonly<{ key: string; body: string }>> {
	if (item.kind === 'post') return [{ key: `reply:${item.threadId ?? ''}`, body: item.body }]
	if (item.title === null) return [{ key: 'note', body: item.body }]
	return [
		{ key: 'topic:title', body: item.title },
		{ key: 'topic', body: item.body },
	]
}

function defaultFutureInput(): string {
	const future = new Date(Date.now() + 2 * 3_600_000)
	return `${future.getFullYear()}-${pad2(future.getMonth() + 1)}-${pad2(future.getDate())}T${pad2(future.getHours())}:${pad2(future.getMinutes())}`
}

/** Stands in while nothing is being removed; its queries are disabled then. */
const EMPTY_ITEM: ScheduledItem = {
	id: '',
	kind: 'post',
	threadId: null,
	title: null,
	body: '',
	scheduledAt: '',
	status: '',
	error: null,
}

/** `thread.badges`: "时间胶囊" / "已解封" tag on capsule threads. */
export function CapsuleBadge({
	thread,
	tagClassName,
}: {
	thread: ThreadDto
	tagClassName?: string
}) {
	const capsule = capsuleOf(thread)
	if (capsule === null) return null
	return (
		<Tag
			tone={capsule.unlocked ? 'success' : capsule.failed ? 'neutral' : 'warning'}
			icon={capsule.unlocked ? Unlock : Lock}
			className={tagClassName}
		>
			{capsule.unlocked ? (
				<Trans>胶囊已解封</Trans>
			) : capsule.failed ? (
				<Trans>胶囊解封失败</Trans>
			) : (
				<Trans>时间胶囊</Trans>
			)}
		</Tag>
	)
}

/** `post.footer`: seal countdown and unlock reminder toggle for locked capsules. */
export function CapsuleFooter({ post }: { post: PostDto }) {
	const viewer = useViewer()?.user ?? null
	const action = useExtAction(EXT_ID)
	const capsule = capsuleOf(post)
	if (post.number !== 1 || capsule === null || capsule.unlocked) return null

	const toggleSubscribe = () =>
		action.submit(capsule.subscribed ? 'unsubscribe' : 'subscribe', { postId: post.id })

	const count = capsule.subscriberCount
	const { error } = action
	if (capsule.failed) {
		return (
			<div className="px-4 pb-3 lg:px-5">
				<div className="border-line bg-control/50 flex flex-col gap-2 rounded-[2px] border px-3 py-2 text-meta">
					<p className="text-ink">
						<Trans>这个时间胶囊没能解封。</Trans>
					</p>
					{capsule.sealedBody !== null && <SealedText text={capsule.sealedBody} />}
				</div>
			</div>
		)
	}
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
							isPending={action.busy}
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

/** The sealed text of a failed capsule, for its author to take back. */
function SealedText({ text }: { text: string }) {
	const { t } = useLingui()
	const [copied, setCopied] = useState<'done' | 'refused' | null>(null)
	const copy = async () => {
		try {
			await navigator.clipboard.writeText(text)
			setCopied('done')
		} catch {
			setCopied('refused')
		}
	}
	return (
		<>
			<p className="text-ink-weak">
				<Trans>原文只有你能看到。你可以复制它，再编辑这条帖子手动发出。</Trans>
			</p>
			<textarea readOnly rows={6} value={text} aria-label={t`胶囊原文`} className="input w-full" />
			<div className="flex items-center gap-2">
				<Button size="sm" tone="secondary" onPress={() => void copy()}>
					<Trans>复制原文</Trans>
				</Button>
				<span role="status" className="text-ink-weak">
					{copied === 'done' && <Trans>已复制</Trans>}
					{copied === 'refused' && <Trans>浏览器不允许复制，请手动选中</Trans>}
				</span>
			</div>
		</>
	)
}

/** `composer.toolbar`: lets an opening post choose scheduled publish or sealed time capsule. */
export function ScheduleToolbarButton({
	opening,
	openingKind,
}: {
	opening: boolean
	openingKind?: 'topic' | 'note'
}) {
	const { t } = useLingui()
	const options = useComposerOptions()
	const [open, setOpen] = useState(false)
	const [mode, setMode] = useState<'none' | 'scheduled' | 'capsule'>('none')
	const [draftMode, setDraftMode] = useState<'scheduled' | 'capsule'>('scheduled')
	const [localValue, setLocalValue] = useState('')
	const [isoValue, setIsoValue] = useState('')
	const [error, setError] = useState<string | undefined>(undefined)

	const hasConflictingFeature = options.hasPoll || options.hasBounty || options.hasLive
	const { setScheduleMode } = options
	useEffect(() => {
		if (openingKind === 'note') {
			setScheduleMode('none')
		} else if (opening && mode !== 'none' && isoValue !== '' && !hasConflictingFeature) {
			setScheduleMode(mode)
		}
	}, [opening, openingKind, mode, isoValue, hasConflictingFeature, setScheduleMode])

	if (!opening || openingKind === 'note') return null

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
					<Trans>定时于 {shortTime(isoValue)}</Trans>
				) : mode === 'capsule' && active ? (
					<Trans>胶囊 {shortTime(isoValue)} 解封</Trans>
				) : (
					<Trans>定时 / 胶囊</Trans>
				)}
			</button>

			<DialogModal
				isOpen={open}
				onOpenChange={setOpen}
				title={<Trans>定时发布 / 时间胶囊</Trans>}
				onSubmit={apply}
				footerClassName="flex items-center justify-end gap-2"
				footer={
					<>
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
					</>
				}
			>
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
						<Trans>目标时间（{browserZone()}）</Trans>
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
			</DialogModal>
		</>
	)
}

/** `user.profile.tabs` (own profile): lists queued posts, with their text and a way back. */
export function ScheduleTab({ profile }: { profile: UserProfileDto }) {
	const { t, i18n } = useLingui()
	const viewer = useViewer()
	const isSelf = viewer?.user?.id === profile.user.id
	const draftsOn = useExtensionRunning('forum-drafts')
	const queryClient = useQueryClient()
	const [removing, setRemoving] = useState<Readonly<{
		item: ScheduledItem
		toDraft: boolean
	}> | null>(null)

	const listQuery = useQuery({
		queryKey: [EXT_ID, 'mine'],
		enabled: isSelf,
		queryFn: async ({ signal }) =>
			parseScheduledList(await getForumJson(`/ext/${EXT_ID}/mine`, signal)),
	})

	// Whether going back to draft would write over something.
	const occupied = useQuery({
		queryKey: [EXT_ID, 'occupied', removing?.item.id],
		enabled: removing?.toDraft === true,
		gcTime: 0,
		queryFn: async ({ signal }) => {
			const found = await Promise.all(
				draftsOf(removing?.item ?? EMPTY_ITEM).map(({ key }) =>
					getForumJson<{ body?: unknown }>(
						`/ext/forum-drafts/get?key=${encodeURIComponent(key)}`,
						signal,
					),
				),
			)
			return found.some((draft) => typeof draft.body === 'string' && draft.body !== '')
		},
	})

	const cancelMutation = useMutation({
		mutationFn: async ({ item, toDraft }: { item: ScheduledItem; toDraft: boolean }) => {
			// The draft is saved first, so a failure leaves the post queued rather than lost.
			if (toDraft) {
				await Promise.all(
					draftsOf(item).map((draft) => postExtJson('forum-drafts', 'save', draft, { i18n })),
				)
			}
			await postExtJson(EXT_ID, 'cancel', { id: item.id }, { i18n })
		},
		onSuccess: () => {
			setRemoving(null)
			void queryClient.invalidateQueries({ queryKey: [EXT_ID, 'mine'] })
		},
	})

	if (!isSelf) return null
	const heading = (
		<SectionLabel>
			<span id="schedule-heading">
				<Trans>待发布的定时内容</Trans>
			</span>
		</SectionLabel>
	)
	if (listQuery.isLoading) {
		return (
			<section aria-labelledby="schedule-heading">
				{heading}
				<Panel className="text-ink-weak px-4 py-3 text-meta">
					<Trans>加载中…</Trans>
				</Panel>
			</section>
		)
	}
	if (listQuery.isError) {
		return (
			<section aria-labelledby="schedule-heading">
				{heading}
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

	const queued = (listQuery.data ?? []).filter(
		(item) => item.status === 'pending' || item.status === 'failed',
	)
	if (queued.length === 0) {
		return (
			<section aria-labelledby="schedule-heading">
				{heading}
				<EmptyState
					icon={CalendarClock}
					title={t`暂无待发布的定时内容`}
					hint={t`可在发帖或回复工具栏中设置定时发布或时间胶囊。`}
				/>
			</section>
		)
	}

	const open = (item: ScheduledItem, toDraft: boolean) => {
		cancelMutation.reset()
		setRemoving({ item, toDraft })
	}
	const removingTitle = removing ? removing.item.title || t`定时回复` : ''
	const cancelError =
		cancelMutation.error instanceof Error ? cancelMutation.error.message : undefined

	return (
		<section aria-labelledby="schedule-heading">
			{heading}
			<Panel className="divide-y divide-line-soft">
				{queued.map((item) => (
					<div key={item.id} className="flex flex-col gap-2 px-4 py-3 text-ui">
						<div className="flex flex-wrap items-center justify-between gap-3">
							<div className="min-w-0 flex-1">
								<p className="text-ink-strong truncate font-bold">{item.title || t`定时回复`}</p>
								<p className="text-ink-weak text-meta">
									{item.status === 'failed' ? (
										<Trans>发布失败，原定时间：</Trans>
									) : (
										<Trans>预计发布：</Trans>
									)}
									<Timestamp iso={item.scheduledAt} />
								</p>
							</div>
							{draftsOn && (
								<Button size="sm" tone="ghost" onPress={() => open(item, true)}>
									<FileInput aria-hidden />
									<Trans>取消并放回草稿</Trans>
								</Button>
							)}
							<Button
								size="sm"
								tone="ghost"
								className="text-[color-mix(in_srgb,var(--c-danger)_55%,var(--c-text-strong))]"
								onPress={() => open(item, false)}
							>
								<Trash2 aria-hidden />
								<Trans>取消</Trans>
							</Button>
						</div>
						{item.error !== null && <FormError message={apiErrorText(i18n, item.error)} />}
						<details className="text-meta">
							<summary className="text-ink-weak hover:text-ink-strong cursor-pointer">
								<Trans>查看正文</Trans>
							</summary>
							<p className="text-ink mt-1 whitespace-pre-wrap break-words">{item.body}</p>
						</details>
					</div>
				))}
			</Panel>
			<ConfirmDialog
				isOpen={removing !== null}
				onOpenChange={(next) => {
					if (!next && !cancelMutation.isPending) setRemoving(null)
				}}
				title={t`取消待发布的「${removingTitle}」？`}
				body={
					removing?.toDraft !== true
						? t`取消后该定时内容将被移除且不会自动发布，无法恢复。`
						: occupied.data === true
							? t`正文会放回草稿并覆盖那里已有的草稿，定时发布同时取消。`
							: t`正文会放回草稿，定时发布同时取消。`
				}
				confirmLabel={t`确认取消`}
				confirmTone={removing?.toDraft === true ? 'primary' : 'danger'}
				isPending={cancelMutation.isPending || (removing?.toDraft === true && occupied.isFetching)}
				error={cancelError}
				onConfirm={() => {
					if (removing !== null) cancelMutation.mutate(removing)
				}}
			/>
		</section>
	)
}
