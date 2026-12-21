import { Trans, useLingui } from '@lingui/react/macro'
import { KeyRound } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useRevalidator } from 'react-router'
import { Button, Notice, Panel, Tag, type NoticeTone } from '@pluxum/ui'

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
				return status.active ? { tone: 'success', message: t`已解锁敏感操作` } : null
			case 'canceled':
				return { tone: 'warning', message: t`已取消验证` }
			case 'mismatch':
				return { tone: 'danger', message: t`验证失败：账号不一致` }
			case 'stale':
				return { tone: 'danger', message: t`验证失败：缺少有效 auth_time` }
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
		status,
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
			setPasswordOpen(open)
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
			setPasswordOpen(false)
			await revalidator.revalidate()
			return true
		},
		startOidc: async () => {
			if (oidcPending) return
			setOidcPending(true)
			setError(undefined)
			setCallbackDismissed(true)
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
			onPress={() => sudo.setPasswordOpen(!sudo.passwordOpen)}
		>
			<Trans>验证身份</Trans>
		</Button>
	)
}

/** Whether sensitive changes are unlocked, and the form that unlocks them. */
export function AdminSudoPanel({ sudo }: { sudo: AdminSudoController }) {
	const { t } = useLingui()
	const [password, setPassword] = useState('')
	const { canOidc, canPassword, oidcLabel, status } = sudo
	const submit = async (event: React.FormEvent) => {
		event.preventDefault()
		if (await sudo.submitPassword(password)) setPassword('')
	}

	return (
		<Panel className="border-line-soft flex flex-col gap-2.5 border px-3.5 py-2.5">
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
						<Trans>改动密钥和安装插件需经 {oidcLabel} 验证</Trans>
					) : canPassword ? (
						<Trans>改动密钥和安装插件需验证身份</Trans>
					) : (
						<Trans>无可用的验证方式</Trans>
					)}
				</span>
				<AdminSudoButton sudo={sudo} className="ml-auto" />
			</div>
			{sudo.callbackNotice && (
				<Notice tone={sudo.callbackNotice.tone}>
					<span className="text-meta">{sudo.callbackNotice.message}</span>
				</Notice>
			)}
			{sudo.passwordOpen && !status.active && canPassword && (
				<form
					onSubmit={(event) => void submit(event)}
					className="flex flex-wrap items-center gap-2"
				>
					<input
						type="password"
						value={password}
						autoComplete="current-password"
						onChange={(event) => setPassword(event.currentTarget.value)}
						aria-label={t`当前账号密码`}
						placeholder={t`当前账号密码`}
						className="input border-line bg-page text-ink-strong hover:border-ink-weak focus:border-accent min-w-0 flex-1 basis-52 border outline-none"
					/>
					<Button
						type="submit"
						size="sm"
						tone="primary"
						isPending={sudo.passwordPending}
						isDisabled={password.length === 0}
					>
						<Trans>确认验证</Trans>
					</Button>
					{canOidc && (
						<Button
							type="button"
							size="sm"
							tone="secondary"
							isPending={sudo.oidcPending}
							onPress={() => void sudo.startOidc()}
						>
							<Trans>通过 {oidcLabel} 验证</Trans>
						</Button>
					)}
				</form>
			)}
			{sudo.error && <span className="text-danger w-full text-meta">{sudo.error}</span>}
		</Panel>
	)
}
