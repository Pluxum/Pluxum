import type { ThreadDto } from '@pluxum/domain'
import { Modal } from '@heroui/react'
import { Award, Coins } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useFetcher, useRouteLoaderData } from 'react-router'
import { Trans, useLingui } from '@lingui/react/macro'

import { Button, type ButtonTone } from '../../components/ui/button'
import { Panel, SectionLabel, Tag, Timestamp } from '../../components/ui/display'
import { KeyboardScope } from '../../components/ui/keyboard-scope'
import { getForumJson } from '../../lib/query'
import { useThreadContext } from '../../lib/thread-context'
import type { loader as rootLoader } from '../../root'
import type { ExtActionResult } from '../../routes/ext-action'
import type { SlotProps } from '../slots'

const EXT_ID = 'forum-bounty'

type BountyData = Readonly<{
	amount: number
	status: string
	expiresAt: string
	winnerUserId: string | null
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
		winnerUserId: typeof value.winnerUserId === 'string' ? value.winnerUserId : null,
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

/** `composer.toolbar`: lets new threads attach an escrowed points bounty. */
export function BountyToolbarButton({ opening }: SlotProps['composer.toolbar']) {
	const [open, setOpen] = useState(false)
	const [amount, setAmount] = useState(20)
	const [days, setDays] = useState(7)
	const [attached, setAttached] = useState<{ amount: number; days: number } | null>(null)
	if (!opening) return null

	const tone: ButtonTone = attached !== null ? 'primary' : 'ghost'
	const points = attached?.amount ?? 0
	return (
		<>
			<input type="hidden" name="bounty" value={attached ? JSON.stringify(attached) : ''} />
			<Button size="sm" tone={tone} onPress={() => setOpen(true)}>
				<Coins aria-hidden size={14} />
				{attached !== null ? <Trans>悬赏 {points} 积分</Trans> : <Trans>悬赏</Trans>}
			</Button>

			<Modal isOpen={open} onOpenChange={setOpen}>
				<Modal.Backdrop isKeyboardDismissDisabled={false}>
					<Modal.Container size="sm">
						<Modal.Dialog>
							<KeyboardScope>
								<Modal.Header>
									<Modal.Heading className="text-ink-strong text-heading font-bold">
										<Trans>设置积分悬赏</Trans>
									</Modal.Heading>
								</Modal.Header>
								<Modal.Body className="flex flex-col gap-3">
									<label className="flex flex-col gap-1">
										<span className="label">
											<Trans>悬赏积分</Trans>
										</span>
										<input
											type="number"
											min={10}
											max={500}
											step={5}
											value={amount}
											onChange={(e) => setAmount(Number(e.target.value) || 10)}
											className="border-line bg-page text-ink-strong h-control rounded-[2px] border px-2.5 text-ui outline-none focus:border-accent"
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
											value={days}
											onChange={(e) => setDays(Number(e.target.value) || 7)}
											className="border-line bg-page text-ink-strong h-control rounded-[2px] border px-2.5 text-ui outline-none focus:border-accent"
										/>
									</label>
									<p className="text-ink-weak text-meta">
										<Trans>采纳最佳回答时自动发放积分；到期未采纳将全额退回。</Trans>
									</p>
								</Modal.Body>
								<Modal.Footer className="flex justify-between gap-2">
									{attached !== null ? (
										<Button
											size="sm"
											tone="ghost"
											onPress={() => {
												setAttached(null)
												setOpen(false)
											}}
										>
											<Trans>取消悬赏</Trans>
										</Button>
									) : (
										<Button size="sm" tone="ghost" onPress={() => setOpen(false)}>
											<Trans>关闭</Trans>
										</Button>
									)}
									<Button
										size="sm"
										tone="primary"
										onPress={() => {
											setAttached({ amount, days })
											setOpen(false)
										}}
									>
										<Trans>确认附带悬赏</Trans>
									</Button>
								</Modal.Footer>
							</KeyboardScope>
						</Modal.Dialog>
					</Modal.Container>
				</Modal.Backdrop>
			</Modal>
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
	return (
		<li className="max-lg:border-line-soft max-lg:border-b">
			<div className="border-warning bg-panel flex flex-wrap items-center justify-between gap-2 border-l-2 px-4 py-2.5 text-ui lg:rounded-[2px] lg:px-5">
				<span className="text-ink-strong flex items-center gap-2 font-medium">
					<Coins aria-hidden size={15} className="text-warning" />
					{bounty.status === 'open' ? (
						<Trans>悬赏进行中 · {amount} 积分奖励给最佳回答</Trans>
					) : bounty.status === 'awarded' ? (
						<Trans>本帖 {amount} 积分悬赏已颁发给获胜回答</Trans>
					) : (
						<Trans>悬赏已结束（积分已退回）</Trans>
					)}
				</span>
				{bounty.status === 'open' && (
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
	const { t } = useLingui()
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer?.user ?? null
	const context = useThreadContext()
	const fetcher = useFetcher<ExtActionResult>()
	const { submit } = fetcher

	const bounty = context ? bountyOf(context.thread) : null
	const available =
		context !== null &&
		bounty !== null &&
		bounty.status === 'open' &&
		post.number > 1 &&
		!post.deleted &&
		viewer !== null &&
		post.author.id !== viewer.id &&
		(context.thread.author.id === viewer.id || context.can.moderate)

	const amount = bounty?.amount ?? 0
	useEffect(() => {
		if (!available) {
			setMenuItems([])
			return
		}
		setMenuItems([
			{
				id: 'bounty-award',
				label: t`颁发 ${amount} 积分悬赏`,
				onAction: () => {
					void submit(JSON.stringify({ threadId: context.thread.id, postId: post.id }), {
						method: 'post',
						action: `/ext/${EXT_ID}/award`,
						encType: 'application/json',
					})
				},
			},
		])
	}, [available, amount, context, post.id, submit, setMenuItems, t])

	return null
}

/** `user.header`: points balance tag on profile and hover cards. */
export function PointsBadge({ user }: SlotProps['user.header']) {
	const ext = user.ext?.[EXT_ID]
	if (!record(ext) || typeof ext.balance !== 'number') return null
	const balance = ext.balance
	return (
		<Tag tone="neutral" icon={Coins}>
			<Trans>{balance} 积分</Trans>
		</Tag>
	)
}

/** `user.profile.tabs`: wallet balance, earned/spent summary, and recent ledger for self/admin. */
export function PointsTab({ profile }: SlotProps['user.profile.tabs']) {
	const query = useQuery({
		queryKey: [EXT_ID, 'wallet', profile.user.id],
		queryFn: async ({ signal }) =>
			parseWallet(
				await getForumJson(
					`/ext/${EXT_ID}/wallet?userId=${encodeURIComponent(profile.user.id)}`,
					signal,
				),
			),
	})

	const wallet = query.data
	if (!wallet) return null

	return (
		<section className="mt-4">
			<SectionLabel>
				<Trans>积分与悬赏流水</Trans>
			</SectionLabel>
			<Panel className="mt-2 flex flex-col gap-3 p-4">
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
								<span className="text-ink">{item.reason}</span>
								<span className="flex items-center gap-3">
									<span
										className={`font-bold tabular-nums ${item.delta >= 0 ? 'text-success' : 'text-danger'}`}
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
