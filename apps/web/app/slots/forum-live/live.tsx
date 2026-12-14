import { isRecord, type ThreadDto } from '@pluxum/domain'
import { Radio, Sparkles, StopCircle } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useRevalidator, useRouteLoaderData } from 'react-router'
import { Trans, useLingui } from '@lingui/react/macro'

import { Button } from '../../components/ui/button'
import { FormError, Tag } from '../../components/ui/display'
import { ConfirmDialog, ErrorDialog } from '../../components/ui/overlay'
import { useComposerOptions } from '../../lib/composer-options'
import { useExtAction } from '../../lib/ext-action'
import { postExtJson } from '../../lib/query'
import { useThreadContext } from '../../lib/thread-context'
import type { loader as rootLoader } from '../../root'
import type { SlotProps } from '../slots'

const EXT_ID = 'forum-live'

type LiveExt = Readonly<{
	status: 'live' | 'ended'
	startedAt: string
	endedAt: string | null
	recapPostId: string | null
}>

type StreamEntry = Readonly<{
	id: string
	number: number
	authorDisplayName: string
	bodyExcerpt: string
	createdAt: string
}>

function liveOf(thread: ThreadDto): LiveExt | null {
	const value = thread.ext[EXT_ID]
	if (!isRecord(value)) return null
	if (
		(value.status !== 'live' && value.status !== 'ended') ||
		typeof value.startedAt !== 'string' ||
		(value.endedAt !== null && typeof value.endedAt !== 'string') ||
		(value.recapPostId !== null && typeof value.recapPostId !== 'string')
	) {
		return null
	}
	return {
		status: value.status,
		startedAt: value.startedAt,
		endedAt: value.endedAt,
		recapPostId: value.recapPostId,
	}
}

function parseStreamPosts(raw: unknown): StreamEntry[] {
	if (!isRecord(raw) || !Array.isArray(raw.posts)) return []
	return raw.posts.flatMap((entry: unknown) =>
		isRecord(entry) &&
		typeof entry.id === 'string' &&
		typeof entry.number === 'number' &&
		typeof entry.authorDisplayName === 'string' &&
		typeof entry.bodyExcerpt === 'string' &&
		typeof entry.createdAt === 'string'
			? [
					{
						id: entry.id,
						number: entry.number,
						authorDisplayName: entry.authorDisplayName,
						bodyExcerpt: entry.bodyExcerpt,
						createdAt: entry.createdAt,
					},
				]
			: [],
	)
}

/** `thread.badges`: "现场中" / "现场回放" tag beside pinned/locked flags. */
export function LiveBadge({ thread, tagClassName }: SlotProps['thread.badges']) {
	const live = liveOf(thread)
	if (live === null) return null
	return (
		<Tag tone={live.status === 'live' ? 'danger' : 'neutral'} icon={Radio} className={tagClassName}>
			{live.status === 'live' ? <Trans>现场中</Trans> : <Trans>现场回放</Trans>}
		</Tag>
	)
}

/** `thread.header`: live status bar with real-time reply long-poll, danmaku toggle & end-recap button. */
export function LiveHeader({ thread }: SlotProps['thread.header']) {
	const { t, i18n } = useLingui()
	const live = liveOf(thread)
	const context = useThreadContext()
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer?.user ?? null
	const revalidator = useRevalidator()
	const [autoStream, setAutoStream] = useState(true)
	const [danmakuOn, setDanmakuOn] = useState(true)
	const [incoming, setIncoming] = useState<StreamEntry[]>([])
	const [refreshing, setRefreshing] = useState(false)
	const [confirmingEnd, setConfirmingEnd] = useState(false)
	const [ending, setEnding] = useState(false)
	const [error, setError] = useState<string | undefined>(undefined)

	const isLive = live?.status === 'live'
	const canEnd =
		isLive && viewer !== null && (thread.author.id === viewer.id || context?.can.moderate === true)

	useEffect(() => {
		if (!isLive || !autoStream) return undefined
		let cancelled = false
		let gen = 0
		let controller: AbortController | null = null
		let timer: number | undefined
		let floor = thread.replyCount + 1

		const step = async (myGen: number, wait: boolean): Promise<void> => {
			if (cancelled || myGen !== gen || document.visibilityState !== 'visible') return
			controller = new AbortController()
			try {
				const qs = new URLSearchParams({
					threadId: thread.id,
					afterFloor: String(floor),
					...(wait ? { wait: '1' } : {}),
				})
				const res = await fetch(`/api/forum/ext/${EXT_ID}/stream?${qs.toString()}`, {
					headers: { accept: 'application/json' },
					signal: controller.signal,
				})
				if (cancelled || myGen !== gen) return
				if (res.ok) {
					const json: unknown = await res.json()
					const posts = parseStreamPosts(json)
					if (posts.length > 0) {
						floor = Math.max(floor, posts[posts.length - 1]?.number ?? floor)
						setIncoming((prev) => {
							const seen = new Set(prev.map((item) => item.id))
							const added = posts.filter((item) => !seen.has(item.id))
							return added.length === 0 ? prev : [...prev, ...added].slice(-16)
						})
					}
					if (isRecord(json) && json.status !== 'live') {
						void revalidator.revalidate()
						return
					}
					timer = window.setTimeout(() => void step(myGen, true), 0)
					return
				}
				timer = window.setTimeout(() => void step(myGen, true), 3_000)
			} catch {
				if (cancelled || myGen !== gen) return
				timer = window.setTimeout(() => void step(myGen, true), 2_000)
			}
		}

		const onVisibility = () => {
			if (document.visibilityState !== 'visible') return
			gen += 1
			if (timer !== undefined) window.clearTimeout(timer)
			controller?.abort()
			void step(gen, false)
		}
		document.addEventListener('visibilitychange', onVisibility)
		void step(gen, false)
		return () => {
			cancelled = true
			if (timer !== undefined) window.clearTimeout(timer)
			document.removeEventListener('visibilitychange', onVisibility)
			controller?.abort()
		}
	}, [isLive, autoStream, thread.id, thread.replyCount, revalidator])

	if (live === null) return null

	const refreshFloors = async () => {
		if (refreshing) return
		setRefreshing(true)
		try {
			await revalidator.revalidate()
			setIncoming([])
		} finally {
			setRefreshing(false)
		}
	}

	const finishLive = async () => {
		if (ending) return
		setEnding(true)
		setError(undefined)
		try {
			await postExtJson(EXT_ID, 'end', { threadId: thread.id }, { i18n })
			setIncoming([])
			setConfirmingEnd(false)
			void revalidator.revalidate()
		} catch (caught) {
			setError(caught instanceof Error && caught.message !== '' ? caught.message : t`操作失败`)
		} finally {
			setEnding(false)
		}
	}

	return (
		<>
			<div className="border-line bg-panel max-lg:-mx-4 max-lg:rounded-none max-lg:border-x-0 flex flex-col gap-2 rounded-[2px] border px-4 py-3 lg:px-5">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div className="flex items-center gap-2 text-ui">
						<Radio
							aria-hidden
							size={15}
							className={
								isLive ? 'text-danger animate-pulse motion-reduce:animate-none' : 'text-ink-weak'
							}
						/>
						<span className="text-ink-strong font-bold">
							{isLive ? <Trans>正在现场讨论中</Trans> : <Trans>现场已结束并生成回顾纪要</Trans>}
						</span>
					</div>
					{isLive && (
						<div className="flex flex-wrap items-center gap-2">
							<Button
								size="sm"
								tone={autoStream ? 'secondary' : 'ghost'}
								aria-pressed={autoStream}
								onPress={() => setAutoStream((v) => !v)}
							>
								{autoStream ? <Trans>实时推送：开</Trans> : <Trans>实时推送：关</Trans>}
							</Button>
							<Button
								size="sm"
								tone={danmakuOn ? 'secondary' : 'ghost'}
								aria-pressed={danmakuOn}
								onPress={() => setDanmakuOn((v) => !v)}
							>
								{danmakuOn ? <Trans>弹幕条：开</Trans> : <Trans>弹幕条：关</Trans>}
							</Button>
							{canEnd && (
								<Button
									size="sm"
									tone="danger"
									isPending={ending}
									onPress={() => setConfirmingEnd(true)}
								>
									<StopCircle aria-hidden />
									<Trans>结束现场并生成纪要</Trans>
								</Button>
							)}
						</div>
					)}
				</div>

				<FormError message={error} />

				{isLive && danmakuOn && incoming.length > 0 && (
					<div className="bg-page/80 border-line-soft flex flex-wrap gap-2 rounded-[2px] border px-2.5 py-1.5 text-meta">
						{incoming.slice(-4).map((item) => (
							<span
								key={item.id}
								className="bg-control text-ink animate-notice-in max-w-full rounded-[2px] px-2 py-0.5 break-words"
							>
								<strong className="text-ink-strong">{item.authorDisplayName}</strong>：
								{item.bodyExcerpt}
							</span>
						))}
					</div>
				)}

				{incoming.length > 0 && (
					<div className="flex items-center justify-between gap-2 text-meta">
						<span className="text-accent font-bold">
							<Sparkles aria-hidden size={12} className="mr-1 inline" />
							{t`收到 ${incoming.length} 条新现场发言`}
						</span>
						<Button
							size="sm"
							tone="secondary"
							isPending={refreshing}
							onPress={() => void refreshFloors()}
						>
							<Trans>刷新楼层</Trans>
						</Button>
					</div>
				)}
			</div>

			<ConfirmDialog
				isOpen={confirmingEnd && canEnd}
				onOpenChange={setConfirmingEnd}
				title={t`结束现场并生成纪要？`}
				body={t`结束后将停止实时流并自动在主题下发表一份现场回顾纪要回复。`}
				confirmLabel={t`确认结束`}
				isPending={ending}
				error={error}
				onConfirm={() => {
					void finishLive()
				}}
			/>
		</>
	)
}

/** `post.actions`: starts or ends live mode on the opening post. */
export function LiveAction({ post, setMenuItems }: SlotProps['post.actions']) {
	const { t } = useLingui()
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer?.user ?? null
	const context = useThreadContext()
	const action = useExtAction(EXT_ID)
	const { submit, busy, error } = action
	const [confirmingEnd, setConfirmingEnd] = useState(false)
	const [errorOpen, setErrorOpen] = useState(false)

	const live = context ? liveOf(context.thread) : null
	const isLive = live?.status === 'live'
	const available =
		context !== null &&
		post.number === 1 &&
		!post.deleted &&
		viewer !== null &&
		(context.thread.author.id === viewer.id || context.can.moderate)

	const [wasBusy, setWasBusy] = useState(false)
	if (busy && !wasBusy) {
		setWasBusy(true)
	} else if (!busy && wasBusy) {
		setWasBusy(false)
		if (action.data?.ok === true) {
			setConfirmingEnd(false)
			setErrorOpen(false)
		} else if (action.data?.ok === false && !confirmingEnd) {
			setErrorOpen(true)
		}
	}

	const threadId = context?.thread.id
	useEffect(() => {
		if (!available || threadId === undefined) {
			setMenuItems([])
			return
		}
		setMenuItems([
			{
				id: 'live-toggle',
				label: isLive ? t`结束现场并生成纪要` : t`开启现场模式`,
				disabled: busy,
				onAction: () => {
					if (isLive) {
						setConfirmingEnd(true)
						return
					}
					submit('start', { threadId })
				},
			},
		])
	}, [available, isLive, busy, threadId, submit, setMenuItems, t])

	if (!available || context === null) return null

	return (
		<>
			<ConfirmDialog
				isOpen={confirmingEnd && isLive}
				onOpenChange={setConfirmingEnd}
				title={t`结束现场并生成纪要？`}
				body={t`结束后将停止实时流并自动在主题下发表一份现场回顾纪要回复。`}
				confirmLabel={t`确认结束`}
				isPending={busy}
				error={error}
				onConfirm={() => submit('end', { threadId: context.thread.id })}
			/>
			<ErrorDialog
				isOpen={errorOpen}
				onClose={() => setErrorOpen(false)}
				title={<Trans>无法开启现场模式</Trans>}
				error={error}
			/>
		</>
	)
}

/** `composer.toolbar`: allows marking a new thread as a live thread at creation time. */
export function LiveToolbarToggle({ opening, openingKind }: SlotProps['composer.toolbar']) {
	const { t } = useLingui()
	const options = useComposerOptions()
	const [enabled, setEnabled] = useState(false)
	if (!opening || openingKind === 'note') return null
	const scheduleConflict = options.scheduleMode !== 'none'
	const active = !scheduleConflict && enabled
	return (
		<>
			<input type="hidden" name="live" value={active ? '1' : ''} />
			<button
				type="button"
				aria-pressed={active}
				disabled={scheduleConflict}
				title={scheduleConflict ? t`定时发布或时间胶囊模式下不能开启现场模式` : undefined}
				onClick={() => {
					const next = !enabled
					setEnabled(next)
					options.setHasLive(next)
				}}
				className={`button button--ghost button--sm disabled:opacity-50 ${active ? 'composer-tool--active' : 'text-ink-weak'}`}
			>
				<Radio aria-hidden />
				{active ? <Trans>已设现场帖</Trans> : <Trans>现场帖</Trans>}
			</button>
		</>
	)
}
