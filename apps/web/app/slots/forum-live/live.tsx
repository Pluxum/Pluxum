import type { ThreadDto } from '@pluxum/domain'
import { AlertDialog } from '@heroui/react'
import { t as tm } from '@lingui/core/macro'
import { Radio, Sparkles, StopCircle } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useFetcher, useRevalidator, useRouteLoaderData } from 'react-router'
import { Trans, useLingui } from '@lingui/react/macro'

import { Button } from '../../components/ui/button'
import { FormError, Tag } from '../../components/ui/display'
import { KeyboardScope } from '../../components/ui/keyboard-scope'
import { ConfirmDialog } from '../../components/ui/overlay'
import { apiErrorTextOfBody } from '../../lib/api-errors'
import { useComposerOptions } from '../../lib/composer-options'
import { useThreadContext } from '../../lib/thread-context'
import type { loader as rootLoader } from '../../root'
import type { ExtActionResult } from '../../routes/ext-action'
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

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null
}

function liveOf(thread: ThreadDto): LiveExt | null {
	const value = thread.ext[EXT_ID]
	if (!record(value)) return null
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
	if (!record(raw) || !Array.isArray(raw.posts)) return []
	return raw.posts.flatMap((entry: unknown) =>
		record(entry) &&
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
					if (record(json) && json.status !== 'live') {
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
			const res = await fetch(`/api/forum/ext/${EXT_ID}/end`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', accept: 'application/json' },
				credentials: 'same-origin',
				body: JSON.stringify({ threadId: thread.id }),
			})
			if (!res.ok) {
				const json: unknown = await res.json().catch(() => null)
				setError(apiErrorTextOfBody(i18n, json) ?? tm(i18n)`操作失败，请重试`)
			} else {
				setIncoming([])
				setConfirmingEnd(false)
				void revalidator.revalidate()
			}
		} catch {
			setError(t`操作失败`)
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

			<AlertDialog
				isOpen={confirmingEnd && canEnd}
				onOpenChange={(next) => {
					if (!ending) setConfirmingEnd(next)
				}}
			>
				<AlertDialog.Backdrop isDismissable={!ending} isKeyboardDismissDisabled={ending}>
					<AlertDialog.Container size="sm">
						<AlertDialog.Dialog>
							<KeyboardScope>
								<AlertDialog.Header>
									<AlertDialog.Heading className="text-ink-strong text-heading font-bold">
										<Trans>结束现场并生成纪要？</Trans>
									</AlertDialog.Heading>
								</AlertDialog.Header>
								<AlertDialog.Body className="text-ink">
									<Trans>结束后将停止实时流并自动在主题下发表一份现场回顾纪要回复。</Trans>
								</AlertDialog.Body>
								<AlertDialog.Footer className="flex justify-end gap-2">
									<Button tone="ghost" isDisabled={ending} onPress={() => setConfirmingEnd(false)}>
										<Trans>取消</Trans>
									</Button>
									<Button tone="danger" isPending={ending} onPress={() => void finishLive()}>
										<Trans>确认结束</Trans>
									</Button>
								</AlertDialog.Footer>
							</KeyboardScope>
						</AlertDialog.Dialog>
					</AlertDialog.Container>
				</AlertDialog.Backdrop>
			</AlertDialog>
		</>
	)
}

/** `post.actions`: starts or ends live mode on the opening post. */
export function LiveAction({ post, setMenuItems }: SlotProps['post.actions']) {
	const { t } = useLingui()
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer?.user ?? null
	const context = useThreadContext()
	const fetcher = useFetcher<ExtActionResult>()
	const { submit } = fetcher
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
	const busy = fetcher.state !== 'idle'
	const error =
		fetcher.state === 'idle' && fetcher.data?.ok === false ? fetcher.data.error : undefined

	const [wasBusy, setWasBusy] = useState(false)
	if (busy && !wasBusy) {
		setWasBusy(true)
	} else if (!busy && wasBusy) {
		setWasBusy(false)
		if (fetcher.data?.ok === true) {
			setConfirmingEnd(false)
			setErrorOpen(false)
		} else if (fetcher.data?.ok === false && !confirmingEnd) {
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
					void submit(JSON.stringify({ threadId }), {
						method: 'post',
						action: `/ext/${EXT_ID}/start`,
						encType: 'application/json',
					})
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
				onConfirm={() => {
					void submit(JSON.stringify({ threadId: context.thread.id }), {
						method: 'post',
						action: `/ext/${EXT_ID}/end`,
						encType: 'application/json',
					})
				}}
			/>
			{errorOpen && error !== undefined && (
				<AlertDialog isOpen onOpenChange={setErrorOpen}>
					<AlertDialog.Backdrop isKeyboardDismissDisabled={false}>
						<AlertDialog.Container size="sm">
							<AlertDialog.Dialog>
								<KeyboardScope>
									<AlertDialog.Header>
										<AlertDialog.Heading className="text-ink-strong text-heading font-bold">
											<Trans>无法开启现场模式</Trans>
										</AlertDialog.Heading>
									</AlertDialog.Header>
									<AlertDialog.Body>
										<FormError message={error} />
									</AlertDialog.Body>
									<AlertDialog.Footer className="flex justify-end">
										<Button tone="primary" onPress={() => setErrorOpen(false)}>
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
