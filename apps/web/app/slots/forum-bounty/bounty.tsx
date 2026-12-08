import type { ThreadDto } from '@pluxum/domain'
import { AlertDialog, Modal } from '@heroui/react'
import type { I18n } from '@lingui/core'
import { t as tm } from '@lingui/core/macro'
import { Award, Coins } from 'lucide-react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useState } from 'react'
import { useRevalidator, useRouteLoaderData } from 'react-router'
import { Trans, useLingui } from '@lingui/react/macro'

import { Button } from '../../components/ui/button'
import {
	FormError,
	MetaList,
	Panel,
	SectionLabel,
	Tag,
	Timestamp,
} from '../../components/ui/display'
import { KeyboardScope } from '../../components/ui/keyboard-scope'
import { apiErrorTextOfBody } from '../../lib/api-errors'
import { useComposerOptions } from '../../lib/composer-options'
import { getForumJson } from '../../lib/query'
import { useThreadContext } from '../../lib/thread-context'
import type { loader as rootLoader } from '../../root'
import type { SlotProps } from '../slots'

const EXT_ID = 'forum-bounty'

type BountyData = Readonly<{
	amount: number
	status: string
	expiresAt: string
	winnerPostId: string | null
}>

type WalletData = Readonly<{
	userId: string
	balance: number
	earnedTotal: number
	spentTotal: number
	ledger: Array<
		Readonly<{
			id: string
			delta: number
			reason: string
			refId: string | null
			createdAt: string
		}>
	>
}>

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null
}

function bountyOf(thread: ThreadDto): BountyData | null {
	const value = thread.ext[EXT_ID]
	if (!record(value)) return null
	if (
		typeof value.amount !== 'number' ||
		typeof value.status !== 'string' ||
		typeof value.expiresAt !== 'string'
	) {
		return null
	}
	return {
		amount: value.amount,
		status: value.status,
		expiresAt: value.expiresAt,
		winnerPostId: typeof value.winnerPostId === 'string' ? value.winnerPostId : null,
	}
}

function parseWallet(raw: unknown): WalletData | null {
	if (
		!record(raw) ||
		typeof raw.userId !== 'string' ||
		typeof raw.balance !== 'number' ||
		typeof raw.earnedTotal !== 'number' ||
		typeof raw.spentTotal !== 'number' ||
		!Array.isArray(raw.ledger)
	) {
		return null
	}
	const ledger = raw.ledger.flatMap((item: unknown) =>
		record(item) &&
		typeof item.id === 'string' &&
		typeof item.delta === 'number' &&
		typeof item.reason === 'string' &&
		typeof item.createdAt === 'string'
			? [
					{
						id: item.id,
						delta: item.delta,
						reason: item.reason,
						refId: typeof item.refId === 'string' ? item.refId : null,
						createdAt: item.createdAt,
					},
				]
			: [],
	)
	return {
		userId: raw.userId,
		balance: raw.balance,
		earnedTotal: raw.earnedTotal,
		spentTotal: raw.spentTotal,
		ledger,
	}
}

function ledgerReasonLabel(i18n: I18n, reason: string): string {
	switch (reason) {
		case 'thread.created':
			return tm(i18n)`发布主题奖励`
		case 'post.created':
			return tm(i18n)`发表回复奖励`
		case 'reaction.received':
			return tm(i18n)`收到点赞或有用`
		case 'bounty.escrow':
			return tm(i18n)`发起悬赏托管`
		case 'bounty.won':
			return tm(i18n)`回答获选发放悬赏`
		case 'bounty.cancelled':
			return tm(i18n)`主题删除退回悬赏`
		case 'bounty.refunded':
			return tm(i18n)`悬赏过期退回`
		default:
			return reason
	}
}

/** `composer.toolbar`: lets new threads attach an escrowed points bounty. */
export function BountyToolbarButton({ opening, openingKind }: SlotProps['composer.toolbar']) {
	const { t } = useLingui()
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer?.user ?? null
	const options = useComposerOptions()
	const [open, setOpen] = useState(false)
	const [amountInput, setAmountInput] = useState('20')
	const [daysInput, setDaysInput] = useState('7')
	const [error, setError] = useState<string | undefined>(undefined)
	const [attached, setAttached] = useState<{ amount: number; days: number } | null>(null)

	const walletQuery = useQuery({
		queryKey: [EXT_ID, 'wallet', viewer?.id ?? 'guest'],
		enabled: open && viewer !== null,
		staleTime: 30_000,
		queryFn: async ({ signal }) =>
			parseWallet(
				await getForumJson(
					`/ext/${EXT_ID}/wallet?userId=${encodeURIComponent(viewer?.id ?? '')}`,
					signal,
				),
			),
	})

	if (!opening || openingKind === 'note' || viewer === null) return null

	const scheduleConflict = options.scheduleMode !== 'none'
	const walletBalance = walletQuery.data?.balance

	const openDialog = () => {
		setAmountInput(String(attached?.amount ?? 20))
		setDaysInput(String(attached?.days ?? 7))
		setError(undefined)
		setOpen(true)
	}

	const confirm = (event: React.FormEvent) => {
		event.preventDefault()
		const amount = Number.parseInt(amountInput.trim(), 10)
		const days = Number.parseInt(daysInput.trim(), 10)
		if (!Number.isFinite(amount) || amount < 10 || amount > 500) {
			setError(t`悬赏积分需在 10 到 500 之间`)
			return
		}
		if (walletBalance !== undefined && amount > walletBalance) {
			setError(t`悬赏积分不能超过当前可用余额（${walletBalance} 积分）`)
			return
		}
		if (!Number.isFinite(days) || days < 1 || days > 30) {
			setError(t`有效天数需在 1 到 30 天之间`)
			return
		}
		setAttached({ amount, days })
		options.setHasBounty(true)
		setError(undefined)
		setOpen(false)
	}

	const points = attached?.amount ?? 0
	const effectiveAttached = scheduleConflict ? null : attached
	return (
		<>
			<input
				type="hidden"
				name="bounty"
				value={effectiveAttached ? JSON.stringify(effectiveAttached) : ''}
			/>
			<button
				type="button"
				aria-pressed={effectiveAttached !== null}
				disabled={scheduleConflict}
				title={scheduleConflict ? t`定时发布或时间胶囊模式下不能附带悬赏` : undefined}
				onClick={openDialog}
				className={`button button--ghost button--sm disabled:opacity-50 ${effectiveAttached !== null ? 'composer-tool--active' : 'text-ink-weak'}`}
			>
				<Coins aria-hidden />
				{effectiveAttached !== null ? <Trans>悬赏 {points} 积分</Trans> : <Trans>悬赏</Trans>}
			</button>

			{open && (
				<Modal isOpen onOpenChange={setOpen}>
					<Modal.Backdrop isKeyboardDismissDisabled={false}>
						<Modal.Container size="sm">
							<Modal.Dialog>
								<KeyboardScope>
									<form onSubmit={confirm} className="flex flex-col gap-3">
										<Modal.Header>
											<Modal.Heading className="text-ink-strong text-heading font-bold">
												<Trans>设置积分悬赏</Trans>
											</Modal.Heading>
										</Modal.Header>
										<Modal.Body className="flex flex-col gap-3">
											<FormError message={error} />
											<div className="bg-control/50 text-ink flex items-center justify-between rounded-[2px] px-3 py-2 text-meta">
												<span>
													<Trans>当前可用积分</Trans>
												</span>
												<span className="text-ink-strong font-bold tabular-nums">
													{walletQuery.isPending
														? t`查询中…`
														: walletBalance !== undefined
															? t`${walletBalance} 积分`
															: t`暂无法读取`}
												</span>
											</div>
											<label className="flex flex-col gap-1">
												<span className="label">
													<Trans>悬赏积分</Trans>
												</span>
												<input
													type="number"
													min={10}
													max={500}
													step={5}
													autoFocus
													value={amountInput}
													onChange={(e) => {
														setAmountInput(e.target.value)
														setError(undefined)
													}}
													className="input w-full"
												/>
											</label>
											<label className="flex flex-col gap-1">
												<span className="label">
													<Trans>有效天数</Trans>
												</span>
												<input
													type="number"
													min={1}
													max={30}
													value={daysInput}
													onChange={(e) => {
														setDaysInput(e.target.value)
														setError(undefined)
													}}
													className="input w-full"
												/>
											</label>
											<p className="text-ink-weak text-meta">
												<Trans>采纳最佳回答时自动发放积分；到期未采纳将全额退回。</Trans>
											</p>
										</Modal.Body>
										<Modal.Footer className="flex items-center justify-end gap-2">
											{attached !== null && (
												<Button
													tone="ghost"
													className="mr-auto text-[color-mix(in_srgb,var(--c-danger)_55%,var(--c-text-strong))]"
													onPress={() => {
														setAttached(null)
														options.setHasBounty(false)
														setOpen(false)
													}}
												>
													<Trans>取消悬赏</Trans>
												</Button>
											)}
											<Button tone="ghost" onPress={() => setOpen(false)}>
												<Trans>取消</Trans>
											</Button>
											<Button tone="primary" type="submit">
												<Trans>确认附带悬赏</Trans>
											</Button>
										</Modal.Footer>
									</form>
								</KeyboardScope>
							</Modal.Dialog>
						</Modal.Container>
					</Modal.Backdrop>
				</Modal>
			)}
		</>
	)
}

/** `thread.badges`: "悬赏 N 积分" / "已结赏" badge on thread rows & detail header. */
export function BountyBadge({ thread, tagClassName }: SlotProps['thread.badges']) {
	const bounty = bountyOf(thread)
	if (bounty === null) return null
	const amount = bounty.amount
	if (bounty.status === 'open') {
		return (
			<Tag tone="warning" icon={Coins} className={tagClassName}>
				<Trans>悬赏 {amount} 积分</Trans>
			</Tag>
		)
	}
	if (bounty.status === 'awarded') {
		return (
			<Tag tone="success" icon={Award} className={tagClassName}>
				<Trans>已结赏 {amount} 积分</Trans>
			</Tag>
		)
	}
	return null
}

/** `post.after`: under opening post #1, highlights active or awarded bounty terms. */
export function BountyBanner({ post, thread }: SlotProps['post.after']) {
	const bounty = bountyOf(thread)
	if (post.number !== 1 || bounty === null) return null
	const amount = bounty.amount
	const isOpen = bounty.status === 'open'
	const isAwarded = bounty.status === 'awarded'
	const borderTone = isOpen ? 'border-warning' : isAwarded ? 'border-success' : 'border-line'
	return (
		<li className="max-lg:border-line-soft max-lg:border-b">
			<div
				className={`${borderTone} bg-panel flex flex-wrap items-center justify-between gap-2 border-l-2 px-4 py-2.5 text-ui lg:rounded-[2px] lg:px-5`}
			>
				<span className="text-ink-strong flex items-center gap-2 font-bold">
					{isAwarded ? (
						<Award aria-hidden size={15} className="text-success shrink-0" />
					) : (
						<Coins
							aria-hidden
							size={15}
							className={isOpen ? 'text-warning shrink-0' : 'text-ink-weak shrink-0'}
						/>
					)}
					{isOpen ? (
						<MetaList as="span" className="flex-wrap">
							<span>
								<Trans>悬赏进行中</Trans>
							</span>
							<span className="text-ink-faint font-normal">
								<Trans>{amount} 积分奖励给最佳回答</Trans>
							</span>
						</MetaList>
					) : isAwarded ? (
						<Trans>本帖 {amount} 积分悬赏已颁发给获胜回答</Trans>
					) : (
						<Trans>悬赏已结束（积分已退回）</Trans>
					)}
				</span>
				{isOpen && (
					<span className="text-ink-weak text-meta">
						<Trans>截止：</Trans>
						<Timestamp iso={bounty.expiresAt} />
					</span>
				)}
			</div>
		</li>
	)
}

/** `post.actions`: lets the bounty sponsor manually award open bounty to any reply. */
export function AwardBountyAction({ post, setMenuItems }: SlotProps['post.actions']) {
	const { t, i18n } = useLingui()
	const meta = useRouteLoaderData<typeof rootLoader>('root')?.meta
	const viewer = meta?.viewer?.user ?? null
	const solvedActive =
		meta?.uiSlots.some((slot) => slot.slot === 'post.actions' && slot.extId === 'forum-solved') ===
		true
	const context = useThreadContext()
	const revalidator = useRevalidator()
	const [confirming, setConfirming] = useState(false)

	const bounty = context ? bountyOf(context.thread) : null
	const available =
		context !== null &&
		bounty !== null &&
		bounty.status === 'open' &&
		post.number > 1 &&
		!post.deleted &&
		viewer !== null &&
		post.author.id !== viewer.id &&
		(context.thread.author.id === viewer.id || context.can.moderate) &&
		!(solvedActive && context.thread.kind === 'topic')

	const awardMutation = useMutation({
		mutationFn: async (input: { threadId: string; postId: string }) => {
			const res = await fetch(`/api/forum/ext/${EXT_ID}/award`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', accept: 'application/json' },
				credentials: 'same-origin',
				body: JSON.stringify(input),
			})
			if (!res.ok) {
				const body: unknown = await res.json().catch(() => null)
				throw new Error(apiErrorTextOfBody(i18n, body) ?? tm(i18n)`操作失败，请重试`)
			}
		},
		onSuccess: () => {
			setConfirming(false)
			void revalidator.revalidate()
		},
	})

	const amount = bounty?.amount ?? 0
	const busy = awardMutation.isPending
	const { reset: resetAward } = awardMutation

	const openConfirm = useCallback(() => {
		resetAward()
		setConfirming(true)
	}, [resetAward])

	useEffect(() => {
		if (!available) {
			setMenuItems([])
			return
		}
		setMenuItems([
			{
				id: 'bounty-award',
				label: t`颁发 ${amount} 积分悬赏`,
				disabled: busy,
				onAction: openConfirm,
			},
		])
	}, [available, amount, busy, openConfirm, setMenuItems, t])

	const floorNumber = post.number
	const winnerName = post.author.displayName
	const error = awardMutation.error instanceof Error ? awardMutation.error.message : undefined

	if (!confirming || !available || context === null) return null

	return (
		<AlertDialog
			isOpen
			onOpenChange={(next) => {
				if (!busy) setConfirming(next)
			}}
		>
			<AlertDialog.Backdrop isDismissable={!busy} isKeyboardDismissDisabled={busy}>
				<AlertDialog.Container size="sm">
					<AlertDialog.Dialog>
						<KeyboardScope>
							<AlertDialog.Header>
								<AlertDialog.Heading className="text-ink-strong text-heading font-bold">
									<Trans>确认颁发 {amount} 积分悬赏？</Trans>
								</AlertDialog.Heading>
							</AlertDialog.Header>
							<AlertDialog.Body className="flex flex-col gap-3 text-ink">
								<FormError message={error} />
								<p>
									<Trans>
										积分将立即发放给 #{floorNumber} 楼答主 {winnerName}，操作不可撤回。
									</Trans>
								</p>
							</AlertDialog.Body>
							<AlertDialog.Footer className="flex justify-end gap-2">
								<Button tone="ghost" isDisabled={busy} onPress={() => setConfirming(false)}>
									<Trans>取消</Trans>
								</Button>
								<Button
									tone="primary"
									isPending={busy}
									onPress={() => {
										if (context !== null) {
											awardMutation.mutate({ threadId: context.thread.id, postId: post.id })
										}
									}}
								>
									<Trans>确认颁发</Trans>
								</Button>
							</AlertDialog.Footer>
						</KeyboardScope>
					</AlertDialog.Dialog>
				</AlertDialog.Container>
			</AlertDialog.Backdrop>
		</AlertDialog>
	)
}

/** `user.header`: points balance tag on profile and hover cards. */
export function PointsBadge({ user }: SlotProps['user.header']) {
	const ext = user.ext?.[EXT_ID]
	if (!record(ext) || typeof ext.balance !== 'number') return null
	const balance = ext.balance
	return (
		<Tag tone="neutral">
			<Trans>{balance} 积分</Trans>
		</Tag>
	)
}

/** `user.profile.tabs`: wallet balance, earned/spent summary, and recent ledger for self/admin. */
export function PointsTab({ profile }: SlotProps['user.profile.tabs']) {
	const { i18n } = useLingui()
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer
	const canView = viewer?.user?.id === profile.user.id || viewer?.roles.includes('admin') === true

	const query = useQuery({
		queryKey: [EXT_ID, 'wallet', profile.user.id],
		enabled: canView,
		queryFn: async ({ signal }) =>
			parseWallet(
				await getForumJson(
					`/ext/${EXT_ID}/wallet?userId=${encodeURIComponent(profile.user.id)}`,
					signal,
				),
			),
	})

	if (!canView) return null

	if (query.isLoading) {
		return (
			<section aria-labelledby="points-heading">
				<SectionLabel>
					<span id="points-heading">
						<Trans>积分与悬赏流水</Trans>
					</span>
				</SectionLabel>
				<Panel className="text-ink-weak px-4 py-3 text-meta">
					<Trans>加载中…</Trans>
				</Panel>
			</section>
		)
	}

	if (query.isError) {
		return (
			<section aria-labelledby="points-heading">
				<SectionLabel>
					<span id="points-heading">
						<Trans>积分与悬赏流水</Trans>
					</span>
				</SectionLabel>
				<Panel className="px-4 py-3">
					<FormError message={tm(i18n)`积分流水加载失败，请重试`} />
				</Panel>
			</section>
		)
	}

	const wallet = query.data
	if (!wallet) return null

	return (
		<section aria-labelledby="points-heading">
			<SectionLabel>
				<span id="points-heading">
					<Trans>积分与悬赏流水</Trans>
				</span>
			</SectionLabel>
			<Panel className="flex flex-col gap-3 px-4 py-3">
				<div className="grid grid-cols-3 gap-2 text-meta">
					<div className="bg-control/50 rounded-[2px] p-2.5">
						<div className="text-ink-weak">
							<Trans>当前余额</Trans>
						</div>
						<div className="text-ink-strong text-title font-bold tabular-nums">
							{wallet.balance}
						</div>
					</div>
					<div className="bg-control/50 rounded-[2px] p-2.5">
						<div className="text-ink-weak">
							<Trans>累计获得</Trans>
						</div>
						<div className="text-ink-strong text-title font-bold tabular-nums">
							{wallet.earnedTotal}
						</div>
					</div>
					<div className="bg-control/50 rounded-[2px] p-2.5">
						<div className="text-ink-weak">
							<Trans>累计支出</Trans>
						</div>
						<div className="text-ink-strong text-title font-bold tabular-nums">
							{wallet.spentTotal}
						</div>
					</div>
				</div>

				{wallet.ledger.length > 0 && (
					<ul className="divide-y divide-line-soft text-ui">
						{wallet.ledger.map((item) => (
							<li
								key={item.id}
								className="flex items-center justify-between gap-2 py-1.5 text-meta"
							>
								<span className="text-ink">{ledgerReasonLabel(i18n, item.reason)}</span>
								<span className="flex items-center gap-3">
									<span
										className={`font-bold tabular-nums ${
											item.delta >= 0
												? 'text-success'
												: 'text-[color-mix(in_srgb,var(--c-danger)_55%,var(--c-text-strong))]'
										}`}
									>
										{item.delta >= 0 ? `+${item.delta}` : item.delta}
									</span>
									<span className="text-ink-weak">
										<Timestamp iso={item.createdAt} />
									</span>
								</span>
							</li>
						))}
					</ul>
				)}
			</Panel>
		</section>
	)
}
