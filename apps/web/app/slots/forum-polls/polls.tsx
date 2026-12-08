import type { PostDto, ThreadDto } from '@pluxum/domain'
import { Modal } from '@heroui/react'
import { BarChart3, Check, Plus, Users, X } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useState } from 'react'
import { useFetcher, useRouteLoaderData } from 'react-router'
import { Trans, useLingui } from '@lingui/react/macro'

import { Button, IconButton } from '../../components/ui/button'
import { FormError, MetaItem, MetaList, Tag, Timestamp } from '../../components/ui/display'
import { NativeSelect } from '../../components/ui/field'
import { KeyboardScope } from '../../components/ui/keyboard-scope'
import { useComposerOptions } from '../../lib/composer-options'
import { getForumJson } from '../../lib/query'
import { useThreadContext } from '../../lib/thread-context'
import {
	POLL_CREATE_WINDOW_MS,
	POLL_DAYS,
	POLL_OPTIONS_MAX,
	POLL_OPTIONS_MIN,
	POLL_OPTION_MAX,
	POLL_QUESTION_MAX,
	POLLS_EXT_ID as EXT_ID,
	pollRequestOf,
	type PollDraft,
} from '../../lib/polls'
import type { loader as rootLoader } from '../../root'
import type { ExtActionResult } from '../../routes/ext-action'
import type { SlotProps } from '../slots'

type Poll = Readonly<{
	question: string
	multiple: boolean
	publicVoters: boolean
	closesAt: string | null
	closed: boolean
	options: ReadonlyArray<Readonly<{ text: string; votes: number }>>
	voters: number
	mine: readonly number[]
}>

const record = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null

/** The poll on a post. Plugin data crosses the API untyped, so its shape is checked here. */
function pollOf(post: PostDto): Poll | null {
	const value = post.ext[EXT_ID]
	if (!record(value)) return null
	const { question, multiple, publicVoters, closesAt, closed, options, voters, mine } = value
	if (
		typeof question !== 'string' ||
		typeof multiple !== 'boolean' ||
		typeof publicVoters !== 'boolean' ||
		(closesAt !== null && typeof closesAt !== 'string') ||
		typeof closed !== 'boolean' ||
		!Array.isArray(options) ||
		typeof voters !== 'number' ||
		!Array.isArray(mine)
	) {
		return null
	}
	const shown = options.flatMap((option: unknown) =>
		record(option) && typeof option.text === 'string' && typeof option.votes === 'number'
			? [{ text: option.text, votes: option.votes }]
			: [],
	)
	const chosen = mine.filter((position: unknown) => typeof position === 'number')
	return {
		question,
		multiple,
		publicVoters,
		closesAt,
		closed,
		options: shown,
		voters,
		mine: chosen,
	}
}

function threadPollOpen(thread: ThreadDto): boolean {
	const value = thread.ext[EXT_ID]
	return record(value) && value.open === true
}

/** `thread.badges`: 「投票」 on a thread whose poll still takes votes. */
export function PollBadge({ thread, tagClassName }: SlotProps['thread.badges']) {
	if (!threadPollOpen(thread)) return null
	return (
		<Tag icon={BarChart3} className={tagClassName}>
			<Trans>投票</Trans>
		</Tag>
	)
}

const EMPTY_DRAFT: PollDraft = {
	question: '',
	options: ['', ''],
	multiple: false,
	publicVoters: false,
	days: 7,
}

/** The poll form: question, choices, one or several, closing, public voters. */
function PollEditor({
	isOpen,
	onOpenChange,
	initial,
	onSave,
	onRemove,
	saveLabel,
	busy = false,
	error,
}: {
	isOpen: boolean
	onOpenChange: (open: boolean) => void
	initial: PollDraft | null
	onSave: (draft: PollDraft) => void
	/** Offered when editing a poll that is attached but not posted yet. */
	onRemove?: () => void
	saveLabel: string
	busy?: boolean
	error?: string
}) {
	const { t } = useLingui()
	const [draft, setDraft] = useState<PollDraft>(initial ?? EMPTY_DRAFT)
	const [opened, setOpened] = useState(isOpen)
	// Each opening starts from what is attached (or a fresh form).
	if (isOpen !== opened) {
		setOpened(isOpen)
		if (isOpen) setDraft(initial ?? EMPTY_DRAFT)
	}
	const filled = draft.options.map((option) => option.trim()).filter((option) => option !== '')
	const duplicate = new Set(filled).size !== filled.length
	const ready = filled.length >= POLL_OPTIONS_MIN && !duplicate
	const setOption = (index: number, text: string) =>
		setDraft((current) => ({
			...current,
			options: current.options.map((option, i) => (i === index ? text : option)),
		}))

	return (
		<Modal isOpen={isOpen} onOpenChange={onOpenChange}>
			<Modal.Backdrop isKeyboardDismissDisabled={false}>
				<Modal.Container size="md">
					<Modal.Dialog>
						<KeyboardScope>
							<form
								className="flex flex-col gap-3"
								onSubmit={(event) => {
									event.preventDefault()
									if (ready) onSave({ ...draft, options: filled })
								}}
							>
								<Modal.Header>
									<Modal.Heading className="text-ink-strong text-heading font-bold">
										<Trans>投票</Trans>
									</Modal.Heading>
								</Modal.Header>
								<Modal.Body className="flex flex-col gap-3">
									<FormError message={error} />
									<input
										aria-label={t`问题（可选）`}
										placeholder={t`问题（可选）`}
										maxLength={POLL_QUESTION_MAX}
										value={draft.question}
										onChange={(event) => {
											const question = event.currentTarget.value
											setDraft((current) => ({ ...current, question }))
										}}
										className="input w-full"
									/>
									<ol className="flex flex-col gap-2">
										{draft.options.map((option, index) => {
											const number = index + 1
											return (
												// oxlint-disable-next-line react/no-array-index-key -- the rows are positions; their text changes as it is typed.
												<li key={index} className="flex items-center gap-2">
													<input
														aria-label={t`选项 ${number}`}
														placeholder={t`选项 ${number}`}
														maxLength={POLL_OPTION_MAX}
														value={option}
														onChange={(event) => setOption(index, event.currentTarget.value)}
														className="input min-w-0 flex-1"
													/>
													{draft.options.length > POLL_OPTIONS_MIN && (
														<IconButton
															label={t`删除选项 ${number}`}
															size="sm"
															onPress={() =>
																setDraft((current) => ({
																	...current,
																	options: current.options.filter((_, i) => i !== index),
																}))
															}
														>
															<X aria-hidden />
														</IconButton>
													)}
												</li>
											)
										})}
									</ol>
									{duplicate && (
										<p role="alert" className="text-danger text-meta">
											<Trans>选项不能重复</Trans>
										</p>
									)}
									{draft.options.length < POLL_OPTIONS_MAX && (
										<Button
											tone="ghost"
											size="sm"
											className="self-start"
											onPress={() =>
												setDraft((current) => ({ ...current, options: [...current.options, ''] }))
											}
										>
											<Plus aria-hidden />
											<Trans>添加选项</Trans>
										</Button>
									)}
									<div className="flex flex-wrap items-center gap-x-5 gap-y-2">
										<label className="flex cursor-pointer items-center gap-2">
											<input
												type="checkbox"
												className="accent-accent size-4"
												checked={draft.multiple}
												onChange={(event) => {
													const multiple = event.currentTarget.checked
													setDraft((current) => ({ ...current, multiple }))
												}}
											/>
											<Trans>允许多选</Trans>
										</label>
										<label className="flex cursor-pointer items-center gap-2">
											<input
												type="checkbox"
												className="accent-accent size-4"
												checked={draft.publicVoters}
												onChange={(event) => {
													const publicVoters = event.currentTarget.checked
													setDraft((current) => ({ ...current, publicVoters }))
												}}
											/>
											<Trans>公开投票人</Trans>
										</label>
									</div>
									<div className="border-line-soft flex items-center justify-between gap-3 border-t pt-3">
										<span className="text-ink-weak text-meta">
											<Trans>截止时间</Trans>
										</span>
										<NativeSelect
											aria-label={t`截止时间`}
											className="w-36"
											value={draft.days === null ? 'never' : String(draft.days)}
											onChange={(event) => {
												const value = event.currentTarget.value
												setDraft((current) => ({
													...current,
													days: value === 'never' ? null : Number(value),
												}))
											}}
										>
											{POLL_DAYS.map((days) => (
												<option key={days} value={days}>
													{t`${days} 天后`}
												</option>
											))}
											<option value="never">{t`不截止`}</option>
										</NativeSelect>
									</div>
								</Modal.Body>
								<Modal.Footer className="flex justify-end gap-2">
									{onRemove !== undefined && (
										<Button
											tone="ghost"
											size="sm"
											className="text-danger mr-auto"
											onPress={onRemove}
										>
											<Trans>移除投票</Trans>
										</Button>
									)}
									<Button tone="ghost" size="sm" onPress={() => onOpenChange(false)}>
										<Trans>取消</Trans>
									</Button>
									<Button
										tone="primary"
										size="sm"
										type="submit"
										isDisabled={!ready}
										isPending={busy}
									>
										{saveLabel}
									</Button>
								</Modal.Footer>
							</form>
						</KeyboardScope>
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	)
}

/**
 * `composer.toolbar`: 「投票」 while writing a new thread or note. The poll is kept beside the text
 * as a hidden `poll` field; the page's action adds it to the thread once it is posted.
 */
export function PollToolbarButton({ opening }: SlotProps['composer.toolbar']) {
	const { t } = useLingui()
	const meta = useRouteLoaderData<typeof rootLoader>('root')?.meta
	const viewer = meta?.viewer.user ?? null
	const canCreate =
		meta === undefined || meta === null || meta.viewer.permissions.includes('polls.create')
	const options = useComposerOptions()
	const [draft, setDraft] = useState<PollDraft | null>(null)
	const [open, setOpen] = useState(false)
	if (!opening || viewer === null || !canCreate) return null
	const scheduleConflict = options.scheduleMode !== 'none'
	const activeDraft = scheduleConflict ? null : draft
	const count = activeDraft?.options.length ?? 0
	return (
		<>
			<button
				type="button"
				disabled={scheduleConflict}
				title={scheduleConflict ? t`定时发布或时间胶囊模式下不能附带投票` : undefined}
				className={`button button--ghost button--sm disabled:opacity-50 ${activeDraft === null ? 'text-ink-weak' : 'composer-tool--active'}`}
				aria-pressed={activeDraft !== null}
				onClick={() => setOpen(true)}
			>
				<BarChart3 aria-hidden />
				{t`投票`}
				{activeDraft !== null && <span className="tabular-nums opacity-70">{t`${count} 项`}</span>}
			</button>
			{activeDraft !== null && (
				<input type="hidden" name="poll" value={JSON.stringify(activeDraft)} />
			)}
			<PollEditor
				isOpen={open}
				onOpenChange={setOpen}
				initial={draft}
				saveLabel={t`确定`}
				onSave={(next) => {
					setDraft(next)
					options.setHasPoll(true)
					setOpen(false)
				}}
				onRemove={
					draft === null
						? undefined
						: () => {
								setDraft(null)
								options.setHasPoll(false)
								setOpen(false)
							}
				}
			/>
		</>
	)
}

/**
 * `post.actions`: 「添加投票」 on the opening post, for its author, in the minutes after posting
 * while it has no poll (when the composer's poll could not be added, or was forgotten).
 */
export function AddPollAction({ post, setMenuItems }: SlotProps['post.actions']) {
	const { t } = useLingui()
	const meta = useRouteLoaderData<typeof rootLoader>('root')?.meta
	const viewer = meta?.viewer.user ?? null
	const canCreate =
		meta === undefined || meta === null || meta.viewer.permissions.includes('polls.create')
	const context = useThreadContext()
	const fetcher = useFetcher<ExtActionResult>()
	const [open, setOpen] = useState(false)
	const [now] = useState(() => Date.now())
	const available =
		context !== null &&
		viewer !== null &&
		canCreate &&
		post.number === 1 &&
		!post.deleted &&
		post.author.id === viewer.id &&
		pollOf(post) === null &&
		now - Date.parse(context.thread.createdAt) < POLL_CREATE_WINDOW_MS
	const openEditor = useCallback(() => setOpen(true), [])
	useEffect(() => {
		setMenuItems(available ? [{ id: 'add-poll', label: t`添加投票`, onAction: openEditor }] : [])
	}, [available, openEditor, setMenuItems, t])
	// A poll that was added closes the form; a refusal keeps it open with the error.
	const [handled, setHandled] = useState(fetcher.data)
	if (fetcher.state === 'idle' && fetcher.data !== handled) {
		setHandled(fetcher.data)
		if (fetcher.data?.ok === true) setOpen(false)
	}
	if (!available) return null
	const error =
		fetcher.state === 'idle' && fetcher.data?.ok === false ? fetcher.data.error : undefined
	return (
		<PollEditor
			isOpen={open}
			onOpenChange={setOpen}
			initial={null}
			saveLabel={t`添加`}
			busy={fetcher.state !== 'idle'}
			error={error}
			onSave={(draft) =>
				void fetcher.submit(
					{ ...pollRequestOf(draft, Date.now()), threadId: context.thread.id },
					{ method: 'post', action: `/ext/${EXT_ID}/create`, encType: 'application/json' },
				)
			}
		/>
	)
}

function percent(votes: number, total: number): number {
	return total === 0 ? 0 : Math.round((votes / total) * 100)
}

/** `post.footer`: the poll under the opening post: choices to vote on, or the results. */
export function PollFooter({ post }: SlotProps['post.footer']) {
	const { t } = useLingui()
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer.user ?? null
	const context = useThreadContext()
	const fetcher = useFetcher<ExtActionResult>()
	const saved = pollOf(post)
	const [changing, setChanging] = useState(false)
	const [picked, setPicked] = useState<readonly number[]>([])
	const [votersOf, setVotersOf] = useState<number | null>(null)
	// A vote that went through ends changing it.
	const [handled, setHandled] = useState(fetcher.data)
	if (fetcher.state === 'idle' && fetcher.data !== handled) {
		setHandled(fetcher.data)
		if (fetcher.data?.ok === true) setChanging(false)
	}
	if (saved === null || context === null) return null
	const poll = saved
	const voted = poll.mine.length > 0
	const canVote = viewer !== null && !poll.closed
	const choosing = canVote && (!voted || changing)
	const busy = fetcher.state !== 'idle'
	const error =
		fetcher.state === 'idle' && fetcher.data?.ok === false ? fetcher.data.error : undefined
	const send = (choices: readonly number[]) =>
		void fetcher.submit(
			{ threadId: context.thread.id, choices: [...choices] },
			{ method: 'post', action: `/ext/${EXT_ID}/vote`, encType: 'application/json' },
		)
	const toggle = (position: number) =>
		setPicked((current) =>
			poll.multiple
				? current.includes(position)
					? current.filter((p) => p !== position)
					: [...current, position]
				: [position],
		)
	// Shares of the people who voted: in a multiple-choice poll they can add up to more than 100%.
	const voters = poll.voters

	return (
		<section aria-label={t`投票`} className="px-4 pb-3 lg:px-5">
			<div className="border-line bg-page flex max-w-xl flex-col gap-2.5 rounded-[2px] border px-3.5 py-3">
				<p className="text-ink-strong flex flex-wrap items-center gap-2 font-bold">
					<BarChart3 aria-hidden size={16} className="text-accent" />
					<span>{poll.question === '' ? t`投票` : poll.question}</span>
					{poll.multiple && <Tag>{t`多选`}</Tag>}
				</p>
				<FormError message={error} />
				<ul className="flex flex-col gap-1.5">
					{poll.options.map((option, position) => {
						const share = percent(option.votes, voters)
						const votes = option.votes
						const mine = poll.mine.includes(position)
						if (choosing) {
							const checked = picked.includes(position)
							return (
								// oxlint-disable-next-line react/no-array-index-key -- options are addressed by position.
								<li key={position}>
									<label className="hover:bg-hover flex cursor-pointer items-center gap-2.5 rounded-[2px] px-2 py-1.5">
										<input
											type={poll.multiple ? 'checkbox' : 'radio'}
											name={`poll-${post.id}`}
											className="accent-accent size-4"
											checked={checked}
											onChange={() => toggle(position)}
										/>
										<span className="text-ink break-words">{option.text}</span>
									</label>
								</li>
							)
						}
						return (
							// oxlint-disable-next-line react/no-array-index-key -- options are addressed by position.
							<li key={position} className="flex flex-col gap-1">
								<div
									className={`bg-panel/60 relative overflow-hidden rounded-[2px] px-2.5 py-1.5 ${
										mine ? 'border-l-accent border-l-2' : ''
									}`}
								>
									<span
										aria-hidden
										className={`absolute inset-y-0 left-0 ${mine ? 'bg-selected' : 'bg-line/45'}`}
										style={{ width: `${share}%` }}
									/>
									<span className="relative flex items-center gap-2">
										{mine && (
											<Check aria-label={t`我的选择`} size={14} className="text-accent shrink-0" />
										)}
										<span
											className={`min-w-0 flex-1 break-words ${mine ? 'text-ink-strong font-bold' : 'text-ink'}`}
										>
											{option.text}
										</span>
										{poll.publicVoters && option.votes > 0 ? (
											<button
												type="button"
												className="text-ink-weak hover:text-ink-strong shrink-0 text-meta tabular-nums underline-offset-2 hover:underline"
												aria-expanded={votersOf === position}
												onClick={() => setVotersOf(votersOf === position ? null : position)}
											>
												<MetaList as="span">
													<MetaItem tone="primary">{share}%</MetaItem>
													<MetaItem tone="tertiary">{t`${votes} 票`}</MetaItem>
												</MetaList>
											</button>
										) : (
											<MetaList as="span" className="shrink-0 text-meta tabular-nums">
												<MetaItem tone="primary">{share}%</MetaItem>
												<MetaItem tone="tertiary">{t`${votes} 票`}</MetaItem>
											</MetaList>
										)}
									</span>
								</div>
								{votersOf === position && (
									<VoterList threadId={context.thread.id} position={position} />
								)}
							</li>
						)
					})}
				</ul>
				<div className="text-ink-weak flex flex-wrap items-center gap-x-3 gap-y-2 text-meta">
					<span className="flex items-center gap-1 tabular-nums">
						<Users aria-hidden size={12} />
						{t`${voters} 人参与`}
					</span>
					{poll.closesAt !== null &&
						(poll.closed ? (
							<span>
								<Trans>已截止</Trans>
							</span>
						) : (
							<span>
								<Trans>截止于</Trans> <Timestamp iso={poll.closesAt} />
							</span>
						))}
					{viewer === null && !poll.closed && (
						<span>
							<Trans>登录后投票</Trans>
						</span>
					)}
					<span className="ml-auto flex items-center gap-2">
						{choosing ? (
							<>
								{changing && (
									<Button tone="ghost" size="sm" onPress={() => setChanging(false)}>
										<Trans>取消</Trans>
									</Button>
								)}
								<Button
									tone="primary"
									size="sm"
									isDisabled={picked.length === 0}
									isPending={busy}
									onPress={() => send(picked)}
								>
									<Trans context="verb">投票</Trans>
								</Button>
							</>
						) : (
							canVote &&
							voted && (
								<>
									<Button tone="ghost" size="sm" isPending={busy} onPress={() => send([])}>
										<Trans>撤回</Trans>
									</Button>
									<Button
										tone="ghost"
										size="sm"
										onPress={() => {
											setPicked(poll.mine)
											setChanging(true)
										}}
									>
										<Trans>改票</Trans>
									</Button>
								</>
							)
						)}
					</span>
				</div>
			</div>
		</section>
	)
}

function VoterList({ threadId, position }: { threadId: string; position: number }) {
	const { t } = useLingui()
	const loaded = useQuery({
		queryKey: [EXT_ID, 'voters', threadId, position],
		queryFn: async ({ signal }) => {
			const body = await getForumJson<{ items?: unknown; total?: unknown }>(
				`/ext/${EXT_ID}/voters?threadId=${encodeURIComponent(threadId)}&option=${position}`,
				signal,
			)
			const items = Array.isArray(body.items)
				? body.items.filter(
						(item: unknown): item is Readonly<{ id: string; displayName: string }> =>
							record(item) && typeof item.id === 'string' && typeof item.displayName === 'string',
					)
				: []
			return { items, total: typeof body.total === 'number' ? body.total : items.length }
		},
	})
	if (loaded.data === undefined) {
		return (
			<p className="text-ink-weak px-2 text-meta">{loaded.isError ? t`加载失败` : t`加载中…`}</p>
		)
	}
	const rest = loaded.data.total - loaded.data.items.length
	return (
		<p className="text-ink-weak px-2 text-meta break-words">
			{loaded.data.items.map((item) => item.displayName).join('、')}
			{rest > 0 && ` ${t`等 ${rest} 人`}`}
		</p>
	)
}
