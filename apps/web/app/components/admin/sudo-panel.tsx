import { Trans, useLingui } from '@lingui/react/macro'
import { KeyRound } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useRevalidator } from 'react-router'
import { Button, DialogModal, Notice, Panel, Tag, type NoticeTone } from '@pluxum/ui'

import {
	formatOidcProviderName,
	mutateAdminRuntimeJson,
	type AdminSudoStatus,
} from '../../lib/admin-p4'

export interface AdminSudoController {
	readonly status: AdminSudoStatus
	readonly canPassword: boolean
	readonly canOidc: boolean
	readonly oidcLabel: string
	readonly callbackNotice: { readonly tone: NoticeTone; readonly message: string } | null
	readonly error: string | undefined
	readonly passwordOpen: boolean
	readonly passwordPending: boolean
	readonly oidcPending: boolean
	readonly setPasswordOpen: (open: boolean) => void
	/** Marks sudo expired locally, opens the re-auth dialog, and retries `retry` once verified. */
	readonly requestChallenge: (retry?: () => Promise<void> | void) => void
	/** Optional hook called right before redirecting to OIDC so pages can stash non-secret drafts. */
	readonly setBeforeOidc: (hook: (() => void) | null) => void
	/** Resolves to whether the password was accepted. */
	readonly submitPassword: (password: string) => Promise<boolean>
	readonly startOidc: () => Promise<void>
}

/**
 * Re-authentication for sensitive changes. `callback` is the `?sudo=` result the identity provider's
 * redirect leaves in the URL; it is removed from the address bar once read.
 */
export function useAdminSudo(
	status: AdminSudoStatus,
	callback: string | null,
): AdminSudoController {
	const { t } = useLingui()
	const revalidator = useRevalidator()
	const [passwordOpen, setPasswordOpen] = useState(false)
	const [passwordPending, setPasswordPending] = useState(false)
	const [oidcPending, setOidcPending] = useState(false)
	const [error, setError] = useState<string | undefined>(undefined)
	const [callbackDismissed, setCallbackDismissed] = useState(false)
	const [expired, setExpired] = useState(false)
	const retryRef = useRef<(() => Promise<void> | void) | null>(null)
	const beforeOidcRef = useRef<(() => void) | null>(null)

	const effectiveStatus: AdminSudoStatus = expired
		? { ...status, active: false, remainingMs: 0 }
		: status

	// A freshly loaded status replaces what this page noticed about the old one.
	const [seenStatus, setSeenStatus] = useState(status)
	if (seenStatus !== status) {
		setSeenStatus(status)
		setExpired(false)
	}
	const [seenCallback, setSeenCallback] = useState(callback)
	if (seenCallback !== callback) {
		setSeenCallback(callback)
		setCallbackDismissed(false)
	}

	useEffect(() => {
		if (callback === null) return
		const current = new URL(window.location.href)
		if (!current.searchParams.has('sudo')) return
		current.searchParams.delete('sudo')
		window.history.replaceState(
			window.history.state,
			'',
			`${current.pathname}${current.search}${current.hash}`,
		)
	}, [callback])

	const describeCallback = (): AdminSudoController['callbackNotice'] => {
		if (!callback || callbackDismissed) return null
		switch (callback) {
			case 'ok':
				return effectiveStatus.active ? { tone: 'success', message: t`已解锁敏感操作` } : null
			case 'canceled':
				return { tone: 'warning', message: t`已取消验证` }
			case 'mismatch':
				return { tone: 'danger', message: t`验证失败：账号不一致` }
			case 'stale':
				return { tone: 'danger', message: t`验证失败：身份提供商没有返回登录时间` }
			case 'expired':
				return { tone: 'warning', message: t`验证已过期，请重试` }
			case 'forbidden':
				return { tone: 'danger', message: t`验证失败：无管理员权限` }
			case 'unavailable':
				return { tone: 'danger', message: t`身份提供商不可用` }
			default:
				return { tone: 'danger', message: t`验证失败，请重试` }
		}
	}

	return {
		status: effectiveStatus,
		canPassword: status.methods === undefined || status.methods.includes('password'),
		canOidc: status.methods?.includes('oidc') ?? false,
		oidcLabel: formatOidcProviderName(status.oidcLabel),
		callbackNotice: describeCallback(),
		error,
		passwordOpen,
		passwordPending,
		oidcPending,
		setPasswordOpen: (open) => {
			setError(undefined)
			if (!open) retryRef.current = null
			setPasswordOpen(open)
		},
		requestChallenge: (retry) => {
			retryRef.current = retry ?? null
			setExpired(true)
			setError(effectiveStatus.active ? t`验证已过期，请重新验证后自动继续` : t`验证身份后自动继续`)
			setPasswordOpen(true)
			void revalidator.revalidate()
		},
		setBeforeOidc: (hook) => {
			beforeOidcRef.current = hook
		},
		submitPassword: async (password) => {
			if (passwordPending || password.length === 0) return false
			setPasswordPending(true)
			setError(undefined)
			setCallbackDismissed(true)
			const result = await mutateAdminRuntimeJson<AdminSudoStatus>('/admin/sudo', {
				method: 'POST',
				body: JSON.stringify({ password }),
			})
			setPasswordPending(false)
			if (!result.ok) {
				setError(result.message)
				return false
			}
			setExpired(false)
			setPasswordOpen(false)
			const retry = retryRef.current
			retryRef.current = null
			await revalidator.revalidate()
			if (retry) await retry()
			return true
		},
		startOidc: async () => {
			if (oidcPending) return
			setOidcPending(true)
			setError(undefined)
			setCallbackDismissed(true)
			beforeOidcRef.current?.()
			const current = new URL(window.location.href)
			current.searchParams.delete('sudo')
			const result = await mutateAdminRuntimeJson<{ url: string }>('/admin/sudo/oidc', {
				method: 'POST',
				body: JSON.stringify({ returnTo: `${current.pathname}${current.search}` }),
			})
			if (!result.ok || !result.data.url) {
				setOidcPending(false)
				setError(result.ok ? t`无法发起 OIDC 验证，请重试` : result.message)
				return
			}
			window.location.assign(result.data.url)
		},
	}
}

/** Starts whichever way of re-authenticating there is; nothing once it is done or impossible. */
export function AdminSudoButton({
	sudo,
	className,
}: {
	sudo: AdminSudoController
	className?: string
}) {
	const { canOidc, canPassword, oidcLabel, status } = sudo
	if (status.active || (!canOidc && !canPassword)) return null
	if (!canPassword) {
		return (
			<Button
				type="button"
				size="sm"
				tone="secondary"
				className={className}
				isPending={sudo.oidcPending}
				onPress={() => void sudo.startOidc()}
			>
				<Trans>通过 {oidcLabel} 验证</Trans>
			</Button>
		)
	}
	return (
		<Button
			type="button"
			size="sm"
			tone="secondary"
			className={className}
			onPress={() => sudo.setPasswordOpen(true)}
		>
			<Trans>验证身份</Trans>
		</Button>
	)
}

/** Whether sensitive changes are unlocked, and the dialog that unlocks them. */
export function AdminSudoPanel({
	sudo,
	quiet = false,
}: {
	sudo: AdminSudoController
	/** Only the dialog and what the last verification said, without the status line. */
	quiet?: boolean
}) {
	const { t } = useLingui()
	const [password, setPassword] = useState('')
	const { canOidc, canPassword, oidcLabel, status } = sudo
	const submit = async (event: React.FormEvent) => {
		event.preventDefault()
		if (await sudo.submitPassword(password)) setPassword('')
	}

	const statusLine = (
		<div className="flex flex-wrap items-center gap-2">
			<KeyRound aria-hidden size={14} className="text-ink-weak shrink-0" />
			<Tag tone={status.active ? 'success' : 'neutral'}>
				{status.active ? t`已解锁` : t`未解锁`}
			</Tag>
			{status.active && status.remainingMs > 0 && (
				<span className="text-ink-faint text-meta tabular-nums">
					{Math.max(1, Math.ceil(status.remainingMs / 60_000))} min
				</span>
			)}
			<span className="text-ink-weak text-meta">
				{status.active ? (
					status.method === 'oidc' ? (
						<Trans>{oidcLabel} 验证</Trans>
					) : (
						<Trans>密码验证</Trans>
					)
				) : canOidc && !canPassword ? (
					<Trans>敏感改动需要经 {oidcLabel} 验证</Trans>
				) : canPassword ? (
					<Trans>敏感改动需要验证身份</Trans>
				) : (
					<Trans>无可用的验证方式</Trans>
				)}
			</span>
			<AdminSudoButton sudo={sudo} className="ml-auto" />
		</div>
	)
	const dialog = (
		<DialogModal
			isOpen={sudo.passwordOpen}
			onOpenChange={(open) => {
				if (!sudo.passwordPending) sudo.setPasswordOpen(open)
			}}
			title={t`验证身份`}
			onSubmit={canPassword ? (event) => void submit(event) : undefined}
			footer={
				<>
					<Button
						type="button"
						tone="ghost"
						isDisabled={sudo.passwordPending}
						onPress={() => sudo.setPasswordOpen(false)}
					>
						<Trans>取消</Trans>
					</Button>
					{canOidc && (
						<Button
							type="button"
							tone="secondary"
							isPending={sudo.oidcPending}
							onPress={() => void sudo.startOidc()}
						>
							<Trans>通过 {oidcLabel} 验证</Trans>
						</Button>
					)}
					{canPassword && (
						<Button
							type="submit"
							tone="primary"
							isPending={sudo.passwordPending}
							isDisabled={password.length === 0}
						>
							<Trans>确认验证</Trans>
						</Button>
					)}
				</>
			}
		>
			<div className="flex flex-col gap-3">
				{canPassword ? (
					<input
						type="password"
						autoFocus
						value={password}
						autoComplete="current-password"
						onChange={(event) => setPassword(event.currentTarget.value)}
						aria-label={t`当前账号密码`}
						placeholder={t`当前账号密码`}
						className="input border-line bg-page text-ink-strong hover:border-ink-weak focus:border-accent w-full border outline-none"
					/>
				) : (
					<p className="text-ink-weak text-meta">
						<Trans>
							当前账号需要通过 {oidcLabel} 完成验证，未保存的非密钥配置会尝试暂存并在返回后恢复。
						</Trans>
					</p>
				)}
				{sudo.error && <span className="text-danger text-meta">{sudo.error}</span>}
			</div>
		</DialogModal>
	)
	if (quiet) {
		return (
			<>
				{sudo.callbackNotice && (
					<Notice tone={sudo.callbackNotice.tone}>
						<span className="text-meta">{sudo.callbackNotice.message}</span>
					</Notice>
				)}
				{dialog}
			</>
		)
	}
	return (
		<Panel className="border-line-soft flex flex-col gap-2.5 border px-3.5 py-2.5">
			{statusLine}
			{sudo.callbackNotice && (
				<Notice tone={sudo.callbackNotice.tone}>
					<span className="text-meta">{sudo.callbackNotice.message}</span>
				</Notice>
			)}
			{dialog}
			{!sudo.passwordOpen && sudo.error && (
				<span className="text-danger w-full text-meta">{sudo.error}</span>
			)}
		</Panel>
	)
}
