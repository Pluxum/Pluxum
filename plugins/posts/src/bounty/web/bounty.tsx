import {
	isRecord,
	type PostDto,
	type ThreadDto,
	type UserDto,
	type UserProfileDto,
} from '@pluxum/domain'
import type { I18n } from '@lingui/core'
import { t as tm } from '@lingui/core/macro'
import { Award, Coins } from 'lucide-react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useState } from 'react'
import { useRevalidator } from 'react-router'
import { Trans, useLingui } from '@lingui/react/macro'
import { useComposerOptions, useExtensionRunning, useThread, useViewer } from '@pluxum/sdk/web'

import {
	Button,
	FormError,
	MetaList,
	Panel,
	SectionLabel,
	Tag,
	Timestamp,
	ConfirmDialog,
	DialogModal,
	type MenuItem,
} from '@pluxum/ui'
import { getForumJson, postExtJson } from '@pluxum/ui'

const EXT_ID = 'forum-bounty'

type BountyData = Readonly<{
	amount: number
	status: string
	expiresAt: string
	winnerPostId: string | null
	canAward: boolean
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

function bountyOf(thread: ThreadDto): BountyData | null {
	const value = thread.ext[EXT_ID]
	if (!isRecord(value)) return null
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
		canAward: value.canAward === true,
	}
}

function parseWallet(raw: unknown): WalletData | null {
	if (
		!isRecord(raw) ||
		typeof raw.userId !== 'string' ||
		typeof raw.balance !== 'number' ||
		typeof raw.earnedTotal !== 'number' ||
		typeof raw.spentTotal !== 'number' ||
		!Array.isArray(raw.ledger)
	) {
		return null
	}
	const ledger = raw.ledger.flatMap((item: unknown) =>
		isRecord(item) &&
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
export function BountyToolbarButton({
	opening,
	openingKind,
}: {
	opening: boolean
	openingKind?: 'topic' | 'note'
}) {
	const { t } = useLingui()
	const viewer = useViewer()?.user ?? null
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

	const { setHasBounty } = options
	useEffect(() => {
		if (openingKind === 'note') {
			setHasBounty(false)
		} else if (opening && attached !== null) {
			setHasBounty(true)
		}
	}, [opening, openingKind, attached, setHasBounty])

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
				<DialogModal
					isOpen
					onOpenChange={setOpen}
					title={<Trans>设置积分悬赏</Trans>}
					onSubmit={confirm}
					footerClassName="flex items-center justify-end gap-2"
					footer={
						<>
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
						</>
					}
				>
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
							step={1}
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
				</DialogModal>
			)}
		</>
	)
}

/** `thread.badges`: "悬赏 N 积分" / "已结赏" badge on thread rows & detail header. */
export function BountyBadge({
	thread,
	tagClassName,
}: {
	thread: ThreadDto
	tagClassName?: string
}) {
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
export function BountyBanner({ post, thread }: { post: PostDto; thread: ThreadDto }) {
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
export function AwardBountyAction({
	post,
	setMenuItems,
}: {
	post: PostDto
	setMenuItems: (items: readonly MenuItem[]) => void
}) {
	const { t, i18n } = useLingui()
	const viewer = useViewer()?.user ?? null
	const solvedActive = useExtensionRunning('forum-solved')
	const context = useThread()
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
		bounty.canAward &&
		!(solvedActive && context.thread.kind === 'topic')

	const awardMutation = useMutation({
		mutationFn: async (input: { threadId: string; postId: string }) => {
			await postExtJson(EXT_ID, 'award', input, { i18n })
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

	return (
		<ConfirmDialog
			isOpen={confirming && available && context !== null}
			onOpenChange={setConfirming}
			title={t`确认颁发 ${amount} 积分悬赏？`}
			body={t`积分将立即发放给 #${floorNumber} 楼答主 ${winnerName}，操作不可撤回。`}
			confirmLabel={t`确认颁发`}
			confirmTone="primary"
			isPending={busy}
			error={error}
			onConfirm={() => {
				if (context !== null) {
					awardMutation.mutate({ threadId: context.thread.id, postId: post.id })
				}
			}}
		/>
	)
}

/** `user.header`: points balance tag on profile and hover cards. */
export function PointsBadge({ user }: { user: UserDto }) {
	const ext = user.ext?.[EXT_ID]
	if (!isRecord(ext) || typeof ext.balance !== 'number') return null
	const balance = ext.balance
	return (
		<Tag tone="neutral">
			<Trans>{balance} 积分</Trans>
		</Tag>
	)
}

/** `user.profile.tabs`: wallet balance, earned/spent summary, and recent ledger for self/admin. */
export function PointsTab({ profile }: { profile: UserProfileDto }) {
	const { i18n } = useLingui()
	const viewer = useViewer()
	const canView =
		viewer?.user?.id === profile.user.id ||
		viewer?.permissions.includes('bounty.manage') === true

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
				<Panel className="flex flex-col gap-3 px-4 py-3">
					<FormError message={tm(i18n)`积分流水加载失败，请重试`} />
					<Button
						size="sm"
						tone="secondary"
						className="self-start"
						onPress={() => void query.refetch()}
					>
						<Trans>重试</Trans>
					</Button>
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
