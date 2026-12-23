import type { UserBanStatusDto, UserProfileDto } from '@pluxum/domain'
import { Ban, ShieldCheck } from 'lucide-react'
import { useExtAction, useViewer } from '@pluxum/sdk/web'
import { useEffect, useRef, useState } from 'react'
import { useRevalidator } from 'react-router'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'

import {
	Button,
	NativeSelect,
	FormError,
	Panel,
	SectionLabel,
	Tag,
	Timestamp,
	ConfirmDialog,
	getForumJson,
} from '@pluxum/ui'
import { actionOk } from '../action-result.ts'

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

/**
 * Whether the viewer may ban this account or change its ban (the server weighs their roles):
 * undefined while unknown or not asked, null when the question failed.
 */
function useCanBan(userId: string): boolean | null | undefined {
	const viewer = useViewer()
	const asks =
		(viewer?.permissions.includes('moderation.ban') ?? false) && viewer?.user?.id !== userId
	const [answer, setAnswer] = useState<{ userId: string; canBan: boolean | null }>()
	useEffect(() => {
		if (!asks) return undefined
		const controller = new AbortController()
		getForumJson<{ canBan: boolean }>(
			`/ext/${EXT_ID}/can-ban?userId=${encodeURIComponent(userId)}`,
			controller.signal,
		).then(
			({ canBan }) => setAnswer({ userId, canBan }),
			() => {
				if (!controller.signal.aborted) setAnswer({ userId, canBan: null })
			},
		)
		return () => controller.abort()
	}, [asks, userId])
	return asks && answer?.userId === userId ? answer.canBan : undefined
}

/** `user.profile.tabs` (status): shows only prominent ban banner when banned (+ unban action for staff). */
export function UserBanTab({ profile }: { profile: UserProfileDto }) {
	const { t } = useLingui()
	const banStatus = banStatusOf(profile.ext[EXT_ID])
	const canManage = useCanBan(profile.user.id)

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

				{canManage === true && <UnbanForm key="unban" user={profile.user} />}
			</Panel>
		</section>
	)
}

/** Staff account-management ban/unban panel mounted inside the "管理账号" dialog. */
export function UserBanManagement({ profile }: { profile: UserProfileDto }) {
	const { t } = useLingui()
	const viewer = useViewer()
	const banStatus = banStatusOf(profile.ext[EXT_ID])
	const isStaff = viewer?.permissions.includes('moderation.ban') ?? false
	const isSelf = viewer?.user?.id === profile.user.id
	const isTargetAdmin = profile.roles.includes('admin')
	const canManage = useCanBan(profile.user.id)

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
						</>
					)}
					{canManage === null && (
						<span role="alert" className="text-danger text-meta">
							<Trans>无法确认能否封禁，请刷新页面重试</Trans>
						</span>
					)}
					{canManage === false && (
						<span className="text-ink-weak text-meta">
							{isTargetAdmin ? t`管理员不可封禁` : t`只能封禁角色权重低于你的账号`}
						</span>
					)}
				</div>
				{canManage === true && (
					<>
						<BanForm
							key={banStatus.banned ? 'edit-ban' : 'new-ban'}
							user={profile.user}
							current={banStatus.banned ? banStatus : null}
						/>
						{banStatus.banned && <UnbanForm key="manage-unban" user={profile.user} />}
					</>
				)}
			</Panel>
		</section>
	)
}

function BanForm({
	user,
	current,
}: {
	user: UserProfileDto['user']
	/** The ban being changed, or null for a new one. */
	current: UserBanStatusDto | null
}) {
	const { t, i18n } = useLingui()
	const revalidator = useRevalidator()
	const action = useExtAction(EXT_ID)
	const userId = user.id
	const { displayName, handle } = user
	const [reason, setReason] = useState(current?.reason ?? '')
	const [duration, setDuration] = useState('24')
	const [confirming, setConfirming] = useState(false)
	const [handledData, setHandledData] = useState(action.data)
	const revalidatedRef = useRef<unknown>(undefined)
	const { busy: submitting, error } = action

	if (!submitting && actionOk(action.data) === true && action.data !== handledData) {
		setHandledData(action.data)
		setConfirming(false)
		if (current === null) setReason('')
	}

	useEffect(() => {
		if (!submitting && actionOk(action.data) === true && action.data !== revalidatedRef.current) {
			revalidatedRef.current = action.data
			void revalidator.revalidate()
		}
	}, [submitting, action.data, revalidator])

	const durationText = i18n._(
		(DURATION_OPTIONS.find((option) => option.value === duration) ?? DURATION_OPTIONS[1]).label,
	)
	const trimmedReason = reason.trim()

	const executeBan = () => {
		if (!trimmedReason) return
		const durationHours = duration === '' ? undefined : Number(duration)
		action.submit('ban', {
			userId,
			reason: trimmedReason,
			durationHours:
				durationHours !== undefined && Number.isFinite(durationHours) ? durationHours : undefined,
		})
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
						{current === null ? t`封禁时长` : t`从现在起再封禁`}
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
					{current === null ? t`封禁账号` : t`修改封禁`}
				</Button>
			</div>
			<p className="text-ink-weak text-meta">
				<Trans>原因只有对方本人和有封禁权限的人能看到。</Trans>
			</p>
			<ConfirmDialog
				isOpen={confirming}
				onOpenChange={setConfirming}
				title={
					current === null
						? t`确认封禁 ${displayName}（@${handle}）？`
						: t`确认修改 ${displayName}（@${handle}）的封禁？`
				}
				body={t`时长：${durationText}。原因：${trimmedReason}`}
				confirmLabel={current === null ? t`确认封禁` : t`确认修改`}
				isPending={submitting}
				error={error}
				onConfirm={executeBan}
			/>
		</form>
	)
}

function UnbanForm({ user }: { user: UserProfileDto['user'] }) {
	const { t } = useLingui()
	const userId = user.id
	const { displayName, handle } = user
	const revalidator = useRevalidator()
	const action = useExtAction(EXT_ID)
	const [note, setNote] = useState('')
	const [confirming, setConfirming] = useState(false)
	const [handledData, setHandledData] = useState(action.data)
	const revalidatedRef = useRef<unknown>(undefined)
	const { busy: submitting, error } = action

	if (!submitting && actionOk(action.data) === true && action.data !== handledData) {
		setHandledData(action.data)
		setConfirming(false)
		setNote('')
	}

	useEffect(() => {
		if (!submitting && actionOk(action.data) === true && action.data !== revalidatedRef.current) {
			revalidatedRef.current = action.data
			void revalidator.revalidate()
		}
	}, [submitting, action.data, revalidator])

	const executeUnban = () => {
		const trimmed = note.trim()
		action.submit('unban', { userId, reason: trimmed || undefined })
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
				title={t`确认解除 ${displayName}（@${handle}）的封禁？`}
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
