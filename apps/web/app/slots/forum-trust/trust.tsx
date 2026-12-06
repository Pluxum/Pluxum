import type { I18n } from '@lingui/core'
import { t as tm } from '@lingui/core/macro'
import { ShieldCheck } from 'lucide-react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useRevalidator, useRouteLoaderData } from 'react-router'
import { Trans, useLingui } from '@lingui/react/macro'

import { Button } from '../../components/ui/button'
import { FormError, Panel, SectionLabel, Tag } from '../../components/ui/display'
import { NativeSelect } from '../../components/ui/field'
import { apiErrorTextOfBody } from '../../lib/api-errors'
import { getForumJson } from '../../lib/query'
import type { loader as rootLoader } from '../../root'
import type { SlotProps } from '../slots'

const EXT_ID = 'forum-trust'
const HEARTBEAT_SECONDS = 30

type TrustStatusData = Readonly<{
	userId: string
	level: number
	computedLevel: number
	pinnedLevel: number | null
	label: string
	visitDays: number
	threadsEntered: number
	readSeconds: number
	posts: number
	likesReceived: number
	canPostLinks: boolean
	nextRequirements: Readonly<{
		targetLevel: number
		visitDays: number
		threadsEntered: number
		readSeconds: number
		posts: number
		likesReceived: number
	}> | null
}>

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null
}

function userTrustOf(ext: Record<string, unknown>): { level: number; label: string } | null {
	const value = ext[EXT_ID]
	if (!record(value) || typeof value.level !== 'number' || typeof value.label !== 'string') {
		return null
	}
	return { level: value.level, label: value.label }
}

function parseTrustStatus(raw: unknown): TrustStatusData | null {
	if (!record(raw)) return null
	if (
		typeof raw.userId !== 'string' ||
		typeof raw.level !== 'number' ||
		typeof raw.computedLevel !== 'number' ||
		(raw.pinnedLevel !== null && typeof raw.pinnedLevel !== 'number') ||
		typeof raw.label !== 'string' ||
		typeof raw.visitDays !== 'number' ||
		typeof raw.threadsEntered !== 'number' ||
		typeof raw.readSeconds !== 'number' ||
		typeof raw.posts !== 'number' ||
		typeof raw.likesReceived !== 'number' ||
		typeof raw.canPostLinks !== 'boolean'
	) {
		return null
	}
	const nr = record(raw.nextRequirements) ? raw.nextRequirements : null
	const nextRequirements =
		nr &&
		typeof nr.targetLevel === 'number' &&
		typeof nr.visitDays === 'number' &&
		typeof nr.threadsEntered === 'number' &&
		typeof nr.readSeconds === 'number' &&
		typeof nr.posts === 'number' &&
		typeof nr.likesReceived === 'number'
			? {
					targetLevel: nr.targetLevel,
					visitDays: nr.visitDays,
					threadsEntered: nr.threadsEntered,
					readSeconds: nr.readSeconds,
					posts: nr.posts,
					likesReceived: nr.likesReceived,
				}
			: null
	return {
		userId: raw.userId,
		level: raw.level,
		computedLevel: raw.computedLevel,
		pinnedLevel: raw.pinnedLevel,
		label: raw.label,
		visitDays: raw.visitDays,
		threadsEntered: raw.threadsEntered,
		readSeconds: raw.readSeconds,
		posts: raw.posts,
		likesReceived: raw.likesReceived,
		canPostLinks: raw.canPostLinks,
		nextRequirements,
	}
}

function trustLevelLabel(i18n: I18n, level: number): string {
	switch (level) {
		case 0:
			return tm(i18n)`TL0 新手`
		case 1:
			return tm(i18n)`TL1 基本成员`
		case 2:
			return tm(i18n)`TL2 活跃成员`
		case 3:
			return tm(i18n)`TL3 核心成员`
		default:
			return `TL${level}`
	}
}

function formatReadDuration(i18n: I18n, totalSeconds: number): string {
	const safe = Math.max(0, Math.round(totalSeconds))
	if (safe < 60) {
		const secs = safe
		return tm(i18n)`${secs} 秒`
	}
	if (safe < 3600) {
		const mins = Math.floor(safe / 60)
		return tm(i18n)`${mins} 分钟`
	}
	const hours = Math.floor(safe / 3600)
	const mins = Math.floor((safe % 3600) / 60)
	return mins > 0 ? tm(i18n)`${hours} 小时 ${mins} 分钟` : tm(i18n)`${hours} 小时`
}

/** `user.header`: shows member's TL0–TL3 trust badge beside their name. */
export function TrustBadge({ user, compact }: SlotProps['user.header']) {
	const { i18n } = useLingui()
	const ext = userTrustOf(user.ext ?? {})
	if (ext === null) return null
	const tone = ext.level >= 2 ? 'success' : ext.level === 1 ? 'accent' : 'neutral'
	return <Tag tone={tone}>{compact ? `TL${ext.level}` : trustLevelLabel(i18n, ext.level)}</Tag>
}

/** `thread.view`: periodically records reading time while signed-in user reads a thread. */
export function TrustHeartbeat({ thread }: SlotProps['thread.view']) {
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer?.user ?? null

	useEffect(() => {
		if (viewer === null) return undefined
		const ping = () => {
			if (document.visibilityState !== 'visible') return
			void fetch(`/api/forum/ext/${EXT_ID}/heartbeat`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', accept: 'application/json' },
				credentials: 'same-origin',
				body: JSON.stringify({ threadId: thread.id, seconds: HEARTBEAT_SECONDS }),
			}).catch(() => undefined)
		}
		const timer = window.setInterval(ping, HEARTBEAT_SECONDS * 1000)
		return () => window.clearInterval(timer)
	}, [thread.id, viewer])

	return null
}

/** `user.profile.tabs`: shows trust progression metrics and admin override control. */
export function TrustTab({ profile }: SlotProps['user.profile.tabs']) {
	const { t, i18n } = useLingui()
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer
	const isAdmin =
		viewer?.permissions.includes('trust.manage') === true ||
		viewer?.roles.includes('admin') === true
	const queryClient = useQueryClient()
	const revalidator = useRevalidator()
	const [overrideValue, setOverrideValue] = useState<string>('')
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState<string | undefined>(undefined)

	const statusQuery = useQuery({
		queryKey: [EXT_ID, 'status', profile.user.id],
		queryFn: async ({ signal }) =>
			parseTrustStatus(
				await getForumJson(
					`/ext/${EXT_ID}/status?userId=${encodeURIComponent(profile.user.id)}`,
					signal,
				),
			),
	})

	if (statusQuery.isLoading) {
		return (
			<section aria-labelledby="trust-heading">
				<SectionLabel>
					<span id="trust-heading">
						<Trans>信任等级</Trans>
					</span>
				</SectionLabel>
				<Panel className="text-ink-weak px-4 py-3 text-meta">
					<Trans>加载中…</Trans>
				</Panel>
			</section>
		)
	}

	if (statusQuery.isError) {
		return (
			<section aria-labelledby="trust-heading">
				<SectionLabel>
					<span id="trust-heading">
						<Trans>信任等级</Trans>
					</span>
				</SectionLabel>
				<Panel className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
					<span className="text-danger text-meta">
						<Trans>信任等级信息加载失败</Trans>
					</span>
					<Button size="sm" tone="secondary" onPress={() => void statusQuery.refetch()}>
						<Trans>重试</Trans>
					</Button>
				</Panel>
			</section>
		)
	}

	const status = statusQuery.data
	if (!status) return null

	const selectedOverride =
		overrideValue !== ''
			? overrideValue
			: status.pinnedLevel === null
				? 'auto'
				: String(status.pinnedLevel)

	const applyOverride = async () => {
		if (busy) return
		setBusy(true)
		setError(undefined)
		const level = selectedOverride === 'auto' ? null : Number(selectedOverride)
		try {
			const res = await fetch(`/api/forum/ext/${EXT_ID}/set-level`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', accept: 'application/json' },
				credentials: 'same-origin',
				body: JSON.stringify({ userId: profile.user.id, level }),
			})
			const json: unknown = await res.json().catch(() => null)
			if (!res.ok) {
				setError(apiErrorTextOfBody(i18n, json) ?? tm(i18n)`操作失败，请重试`)
			} else {
				const parsed = parseTrustStatus(json)
				if (parsed) queryClient.setQueryData([EXT_ID, 'status', profile.user.id], parsed)
				setOverrideValue('')
				void revalidator.revalidate()
			}
		} catch {
			setError(t`请求失败`)
		} finally {
			setBusy(false)
		}
	}

	const next = status.nextRequirements
	return (
		<section aria-labelledby="trust-heading">
			<SectionLabel>
				<span id="trust-heading">
					<Trans>信任等级</Trans>
				</span>
			</SectionLabel>
			<Panel className="flex flex-col gap-3 px-4 py-3">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div className="flex flex-wrap items-center gap-2">
						<Tag
							tone={status.level >= 2 ? 'success' : status.level === 1 ? 'accent' : 'neutral'}
							icon={ShieldCheck}
						>
							{trustLevelLabel(i18n, status.level)}
						</Tag>
						{status.pinnedLevel !== null && (
							<span className="text-ink-weak text-meta">
								<Trans>管理员指定（自动计算为 TL{status.computedLevel}）</Trans>
							</span>
						)}
					</div>
					<span className="text-ink-weak text-meta">
						{status.canPostLinks ? <Trans>外链权限已解锁</Trans> : <Trans>TL1 解锁外链权限</Trans>}
					</span>
				</div>

				<div className="grid grid-cols-2 gap-2 text-meta sm:grid-cols-5">
					<div className="bg-control/50 rounded-[2px] p-2">
						<div className="text-ink-weak">
							<Trans>访问天数</Trans>
						</div>
						<div className="text-ink-strong font-bold tabular-nums">
							{status.visitDays}
							{next ? ` / ${next.visitDays}` : ''}
						</div>
					</div>
					<div className="bg-control/50 rounded-[2px] p-2">
						<div className="text-ink-weak">
							<Trans>阅读主题</Trans>
						</div>
						<div className="text-ink-strong font-bold tabular-nums">
							{status.threadsEntered}
							{next ? ` / ${next.threadsEntered}` : ''}
						</div>
					</div>
					<div className="bg-control/50 rounded-[2px] p-2">
						<div className="text-ink-weak">
							<Trans>阅读时长</Trans>
						</div>
						<div className="text-ink-strong font-bold tabular-nums">
							{formatReadDuration(i18n, status.readSeconds)}
							{next ? ` / ${formatReadDuration(i18n, next.readSeconds)}` : ''}
						</div>
					</div>
					<div className="bg-control/50 rounded-[2px] p-2">
						<div className="text-ink-weak">
							<Trans>发帖与回复</Trans>
						</div>
						<div className="text-ink-strong font-bold tabular-nums">
							{status.posts}
							{next && next.posts > 0 ? ` / ${next.posts}` : ''}
						</div>
					</div>
					<div className="bg-control/50 rounded-[2px] p-2 max-sm:col-span-2">
						<div className="text-ink-weak">
							<Trans>获得反馈</Trans>
						</div>
						<div className="text-ink-strong font-bold tabular-nums">
							{status.likesReceived}
							{next && next.likesReceived > 0 ? ` / ${next.likesReceived}` : ''}
						</div>
					</div>
				</div>

				{isAdmin && (
					<div className="border-line-soft flex flex-col gap-2.5 border-t pt-3">
						<FormError message={error} />
						<div className="flex flex-wrap items-center gap-2">
							<span className="text-ink-weak text-meta">
								<Trans>管理员设定：</Trans>
							</span>
							<NativeSelect
								aria-label={t`信任等级设定`}
								value={selectedOverride}
								onChange={(e) => setOverrideValue(e.target.value)}
								className="w-40"
							>
								<option value="auto">{t`自动计算`}</option>
								<option value="0">TL0</option>
								<option value="1">TL1</option>
								<option value="2">TL2</option>
								<option value="3">TL3</option>
							</NativeSelect>
							<Button size="md" tone="secondary" isPending={busy} onPress={applyOverride}>
								<Trans>应用等级</Trans>
							</Button>
						</div>
					</div>
				)}
			</Panel>
		</section>
	)
}
