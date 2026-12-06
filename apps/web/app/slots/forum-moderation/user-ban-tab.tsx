import type { UserBanStatusDto, UserProfileDto } from '@pluxum/domain'
import { Ban, ShieldCheck } from 'lucide-react'
import { useState } from 'react'
import { useFetcher, useRouteLoaderData } from 'react-router'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'

import { Button } from '../../components/ui/button'
import { NativeSelect } from '../../components/ui/field'
import { FormError, Panel, SectionLabel, Tag, Timestamp } from '../../components/ui/display'
import { ConfirmDialog } from '../../components/ui/overlay'
import type { loader as rootLoader } from '../../root'
import type { ExtActionResult } from '../../routes/ext-action'

const EXT_ID = 'forum-moderation'
const REASON_MAX = 500

const DURATION_OPTIONS = [
	{ value: '1', label: msg`1 小时` },
	{ value: '24', label: msg`24 小时` },
	{ value: '168', label: msg`7 天` },
	{ value: '720', label: msg`30 天` },
	{ value: '', label: msg`永久封禁` },
] as const

/** Parses untrusted `user.ext['forum-moderation']` data into a normalized `UserBanStatusDto`. */
export function banStatusOf(value: unknown): UserBanStatusDto {
	if (typeof value !== 'object' || value === null || !('banned' in value)) {
		return { banned: false }
	}
	if (value.banned !== true) return { banned: false }
	const reason = 'reason' in value && typeof value.reason === 'string' ? value.reason : undefined
	const expiresAt =
		'expiresAt' in value && (typeof value.expiresAt === 'string' || value.expiresAt === null)
			? value.expiresAt
			: null
	return {
		banned: true,
		...(reason === undefined ? {} : { reason }),
		expiresAt,
	}
}

/** `user.profile.tabs` (status): shows only prominent ban banner when banned (+ unban action for staff). */
export function UserBanTab({ profile }: { profile: UserProfileDto }) {
	const { t } = useLingui()
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer
	const banStatus = banStatusOf(profile.ext[EXT_ID])
	const isStaff = viewer?.permissions.includes('moderation.ban') ?? false
	const isSelf = viewer?.user?.id === profile.user.id
	const isTargetAdmin = profile.roles.includes('admin')
	const canManage = isStaff && !isSelf && !isTargetAdmin

	if (!banStatus.banned) {
		return null
	}

	return (
		<section aria-labelledby="moderation-status-heading">
			<SectionLabel>
				<span id="moderation-status-heading">
					<Trans>账号状态</Trans>
				</span>
			</SectionLabel>
			<Panel className="flex flex-col gap-3 px-4 py-3">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div className="flex flex-wrap items-center gap-2">
						<Tag tone="danger" icon={Ban}>
							<Trans>已封禁</Trans>
						</Tag>
						<span className="text-ink-weak text-meta">
							{banStatus.expiresAt != null ? (
								<>
									<Trans>封禁至</Trans> <Timestamp iso={banStatus.expiresAt} />
								</>
							) : (
								t`永久封禁`
							)}
						</span>
					</div>
				</div>

				{banStatus.reason !== undefined && (
					<p className="border-line bg-control text-ink rounded-[2px] border px-3 py-2 text-ui break-words">
						<span className="text-ink-weak">
							<Trans>封禁原因：</Trans>
						</span>
						{banStatus.reason}
					</p>
				)}

				{canManage && <UnbanForm key="unban" userId={profile.user.id} />}
			</Panel>
		</section>
	)
}

/** Staff account-management ban/unban panel mounted inside the "管理账号" dialog. */
export function UserBanManagement({ profile }: { profile: UserProfileDto }) {
	const { t } = useLingui()
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer
	const banStatus = banStatusOf(profile.ext[EXT_ID])
	const isStaff = viewer?.permissions.includes('moderation.ban') ?? false
	const isSelf = viewer?.user?.id === profile.user.id
	const isTargetAdmin = profile.roles.includes('admin')
	const canManage = isStaff && !isSelf && !isTargetAdmin

	if (!isStaff || isSelf) return null

	return (
		<section aria-labelledby="manage-ban-heading">
			<SectionLabel>
				<span id="manage-ban-heading">
					<Trans>封禁状态管理</Trans>
				</span>
			</SectionLabel>
			<Panel className="border-line flex flex-col gap-3 border p-4">
				<div className="flex flex-wrap items-center gap-2">
					{banStatus.banned ? (
						<>
							<Tag tone="danger" icon={Ban}>
								<Trans>已封禁</Trans>
							</Tag>
							<span className="text-ink-weak text-meta">
								{banStatus.expiresAt != null ? (
									<>
										<Trans>封禁至</Trans> <Timestamp iso={banStatus.expiresAt} />
									</>
								) : (
									t`永久封禁`
								)}
							</span>
						</>
					) : (
						<>
							<Tag tone="success" icon={ShieldCheck}>
								<Trans>正常</Trans>
							</Tag>
							{isTargetAdmin && (
								<span className="text-ink-weak text-meta">
									<Trans>管理员不可封禁</Trans>
								</span>
							)}
						</>
					)}
				</div>
				{canManage &&
					(banStatus.banned ? (
						<UnbanForm key="manage-unban" userId={profile.user.id} />
					) : (
						<BanForm key="manage-ban" userId={profile.user.id} />
					))}
			</Panel>
		</section>
	)
}

function BanForm({ userId }: { userId: string }) {
	const { t, i18n } = useLingui()
	const fetcher = useFetcher<ExtActionResult>()
	const [reason, setReason] = useState('')
	const [duration, setDuration] = useState('24')
	const [confirming, setConfirming] = useState(false)
	const [handledData, setHandledData] = useState(fetcher.data)
	const submitting = fetcher.state !== 'idle'
	const error =
		fetcher.state === 'idle' && fetcher.data?.ok === false ? fetcher.data.error : undefined

	if (!submitting && fetcher.data?.ok === true && fetcher.data !== handledData) {
		setHandledData(fetcher.data)
		setConfirming(false)
		setReason('')
	}

	const durationText = i18n._(
		(DURATION_OPTIONS.find((option) => option.value === duration) ?? DURATION_OPTIONS[1]).label,
	)
	const trimmedReason = reason.trim()

	const executeBan = () => {
		if (!trimmedReason) return
		const durationHours = duration === '' ? undefined : Number(duration)
		void fetcher.submit(
			{
				userId,
				reason: trimmedReason,
				...(durationHours !== undefined && Number.isFinite(durationHours) ? { durationHours } : {}),
			},
			{
				method: 'post',
				action: `/ext/${EXT_ID}/ban`,
				encType: 'application/json',
			},
		)
	}

	return (
		<form
			className="border-line flex flex-col gap-2.5 border-t pt-3"
			onSubmit={(event) => {
				event.preventDefault()
				if (trimmedReason) setConfirming(true)
			}}
		>
			<FormError message={error} />
			<div className="flex flex-wrap items-end gap-2">
				<label className="flex min-w-0 flex-1 basis-52 flex-col gap-1">
					<span className="text-ink-weak text-meta">
						<Trans>封禁原因</Trans>
					</span>
					<input
						type="text"
						value={reason}
						onChange={(event) => setReason(event.currentTarget.value)}
						maxLength={REASON_MAX}
						required
						className="border-line bg-page text-ink-strong placeholder:text-ink-weak/60 hover:border-ink-weak focus:border-accent h-control w-full rounded-[2px] border px-2.5 text-ui outline-none"
					/>
				</label>
				<label className="flex flex-col gap-1">
					<span className="text-ink-weak text-meta">
						<Trans>封禁时长</Trans>
					</span>
					<NativeSelect
						value={duration}
						onChange={(event) => setDuration(event.currentTarget.value)}
						aria-label={t`封禁时长`}
					>
						{DURATION_OPTIONS.map((option) => (
							<option key={option.value} value={option.value}>
								{i18n._(option.label)}
							</option>
						))}
					</NativeSelect>
				</label>
				<Button
					tone="danger"
					size="md"
					type="submit"
					isPending={submitting}
					isDisabled={trimmedReason.length === 0 || submitting}
				>
					<Trans>封禁账号</Trans>
				</Button>
			</div>
			<ConfirmDialog
				isOpen={confirming}
				onOpenChange={setConfirming}
				title={t`确认封禁该账号？`}
				body={t`时长：${durationText}。原因：${trimmedReason}`}
				confirmLabel={t`确认封禁`}
				isPending={submitting}
				error={error}
				onConfirm={executeBan}
			/>
		</form>
	)
}

function UnbanForm({ userId }: { userId: string }) {
	const { t } = useLingui()
	const fetcher = useFetcher<ExtActionResult>()
	const [note, setNote] = useState('')
	const [confirming, setConfirming] = useState(false)
	const [handledData, setHandledData] = useState(fetcher.data)
	const submitting = fetcher.state !== 'idle'
	const error =
		fetcher.state === 'idle' && fetcher.data?.ok === false ? fetcher.data.error : undefined

	if (!submitting && fetcher.data?.ok === true && fetcher.data !== handledData) {
		setHandledData(fetcher.data)
		setConfirming(false)
		setNote('')
	}

	const executeUnban = () => {
		const trimmed = note.trim()
		void fetcher.submit(
			{
				userId,
				...(trimmed ? { reason: trimmed } : {}),
			},
			{
				method: 'post',
				action: `/ext/${EXT_ID}/unban`,
				encType: 'application/json',
			},
		)
	}

	return (
		<form
			className="border-line flex flex-col gap-2.5 border-t pt-3"
			onSubmit={(event) => {
				event.preventDefault()
				setConfirming(true)
			}}
		>
			<FormError message={error} />
			<div className="flex flex-wrap items-end gap-2">
				<label className="flex min-w-0 flex-1 basis-52 flex-col gap-1">
					<span className="text-ink-weak text-meta">
						<Trans>解封备注（可选）</Trans>
					</span>
					<input
						type="text"
						value={note}
						onChange={(event) => setNote(event.currentTarget.value)}
						maxLength={REASON_MAX}
						className="border-line bg-page text-ink-strong placeholder:text-ink-weak/60 hover:border-ink-weak focus:border-accent h-control w-full rounded-[2px] border px-2.5 text-ui outline-none"
					/>
				</label>
				<Button tone="secondary" size="md" type="submit" isPending={submitting}>
					<Trans>解除封禁</Trans>
				</Button>
			</div>
			<ConfirmDialog
				isOpen={confirming}
				onOpenChange={setConfirming}
				title={t`确认解除封禁？`}
				body={t`解除后该成员将恢复正常发帖与互动权限。`}
				confirmLabel={t`确认解封`}
				confirmTone="primary"
				isPending={submitting}
				error={error}
				onConfirm={executeUnban}
			/>
		</form>
	)
}
