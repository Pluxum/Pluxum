import type { UserProfileDto } from '@pluxum/domain'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useRevalidator } from 'react-router'
import type { I18n } from '@lingui/core'
import { t as tm } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'

import { useViewer } from '@pluxum/sdk/web'
import {
	Button,
	FormError,
	Notice,
	Panel,
	SectionLabel,
	Timestamp,
	TextInputField,
	apiErrorTextOfBody,
} from '@pluxum/ui'

type Account = Readonly<{
	email: string
	emailVerified?: boolean
	createdAt: string
	passwordChangedAt: string
}>
type Me = Readonly<{ account: Account | null; passwordMin: number }>
type Editing = 'email' | 'password' | 'delete' | null

function isAccount(value: unknown): value is Account {
	return (
		typeof value === 'object' &&
		value !== null &&
		'email' in value &&
		typeof value.email === 'string' &&
		'createdAt' in value &&
		typeof value.createdAt === 'string' &&
		'passwordChangedAt' in value &&
		typeof value.passwordChangedAt === 'string'
	)
}

function isMe(value: unknown): value is Me {
	return (
		typeof value === 'object' &&
		value !== null &&
		'account' in value &&
		(value.account === null || isAccount(value.account)) &&
		'passwordMin' in value &&
		typeof value.passwordMin === 'number'
	)
}

type Outcome = Readonly<{ ok: true; body: unknown }> | Readonly<{ ok: false; error: string }>

/** One call to Pluxum Accounts through the web app's API proxy, which passes the cookie both ways. */
async function call(i18n: I18n, path: string, input?: unknown): Promise<Outcome> {
	try {
		const response = await fetch(
			`/api/forum/accounts${path}`,
			input === undefined
				? { headers: { accept: 'application/json' } }
				: {
						method: 'POST',
						headers: { 'content-type': 'application/json', accept: 'application/json' },
						body: JSON.stringify(input),
					},
		)
		const body: unknown = await response.json().catch(() => null)
		if (response.ok) return { ok: true, body }
		return {
			ok: false,
			error: apiErrorTextOfBody(i18n, body) ?? tm(i18n)`操作失败，请重试`,
		}
	} catch {
		return { ok: false, error: tm(i18n)`网络错误，请重试` }
	}
}

function text(form: FormData, name: string): string {
	const value = form.get(name)
	return typeof value === 'string' ? value : ''
}

/**
 * `user.profile.tabs` (own profile, email-and-password accounts only): the address, the password
 * and deleting the account. Each change asks for the current password.
 */
export function AccountSettings({ profile }: { profile: UserProfileDto }) {
	const { t, i18n } = useLingui()
	const viewer = useViewer()
	const isSelf = viewer?.user?.id === profile.user.id
	const revalidator = useRevalidator()
	const [me, setMe] = useState<Me | null>(null)
	const [loadState, setLoadState] = useState<'loading' | 'loaded' | 'error'>('loading')
	const [editing, setEditing] = useState<Editing>(null)
	const [error, setError] = useState<string | undefined>()
	const [done, setDone] = useState<string | undefined>()
	const [busy, setBusy] = useState(false)
	const busyRef = useRef(false)
	const mountedRef = useRef(true)
	useEffect(() => {
		mountedRef.current = true
		return () => {
			mountedRef.current = false
		}
	}, [])

	useEffect(() => {
		if (!isSelf) return undefined
		let live = true
		void (async () => {
			const outcome = await call(i18n, '/me')
			if (!live) return
			if (outcome.ok && isMe(outcome.body)) {
				setMe(outcome.body)
				setLoadState('loaded')
			} else {
				setLoadState('error')
			}
		})()
		return () => {
			live = false
		}
	}, [isSelf, i18n])

	async function retryLoad() {
		setLoadState('loading')
		const outcome = await call(i18n, '/me')
		if (!mountedRef.current) return
		if (outcome.ok && isMe(outcome.body)) {
			setMe(outcome.body)
			setLoadState('loaded')
		} else {
			setLoadState('error')
		}
	}

	if (!isSelf) return null
	if (loadState === 'loading') {
		return (
			<section aria-labelledby="account-settings-heading">
				<SectionLabel>
					<span id="account-settings-heading">
						<Trans>登录账号</Trans>
					</span>
				</SectionLabel>
				<Panel className="text-ink-weak px-4 py-3 text-meta">
					<Trans>加载中…</Trans>
				</Panel>
			</section>
		)
	}
	if (loadState === 'error' || me === null) {
		return (
			<section aria-labelledby="account-settings-heading">
				<SectionLabel>
					<span id="account-settings-heading">
						<Trans>登录账号</Trans>
					</span>
				</SectionLabel>
				<Panel className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
					<span className="text-danger text-meta">
						<Trans>账号信息加载失败</Trans>
					</span>
					<Button size="sm" tone="secondary" onPress={() => void retryLoad()}>
						<Trans>重试</Trans>
					</Button>
				</Panel>
			</section>
		)
	}
	// Signed in through the identity provider: its account settings live there.
	if (me.account === null) {
		return (
			<section aria-labelledby="account-settings-heading">
				<SectionLabel>
					<span id="account-settings-heading">
						<Trans>登录账号</Trans>
					</span>
				</SectionLabel>
				<Panel className="text-ink-weak px-4 py-3 text-meta">
					<Trans>当前账号通过外部身份源登录，邮箱、密码与安全设置请在对应的身份源管理。</Trans>
				</Panel>
			</section>
		)
	}
	const account = me.account
	const passwordMin = me.passwordMin

	const open = (next: Editing) => {
		setEditing(next)
		setError(undefined)
		setDone(undefined)
	}

	async function submit(event: FormEvent<HTMLFormElement>, path: string, input: unknown) {
		event.preventDefault()
		if (busyRef.current) return null
		busyRef.current = true
		setBusy(true)
		setError(undefined)
		const outcome = await call(i18n, path, input)
		busyRef.current = false
		if (!mountedRef.current) return null
		setBusy(false)
		if (!outcome.ok) {
			setError(outcome.error)
			return null
		}
		return outcome.body
	}

	async function changeEmail(event: FormEvent<HTMLFormElement>) {
		const form = new FormData(event.currentTarget)
		const body = await submit(event, '/email', {
			email: text(form, 'email'),
			password: text(form, 'password'),
		})
		if (body === null) return
		const next =
			typeof body === 'object' && body !== null && 'account' in body ? body.account : null
		if (isAccount(next)) setMe({ account: next, passwordMin: me?.passwordMin ?? 8 })
		setEditing(null)
		setDone(t`邮箱已更换`)
		// A new address may need confirming: the page-wide notice comes from the root loader.
		void revalidator.revalidate()
	}

	async function changePassword(event: FormEvent<HTMLFormElement>) {
		const form = new FormData(event.currentTarget)
		const password = text(form, 'password')
		if (password !== text(form, 'confirmPassword')) {
			event.preventDefault()
			setError(t`两次输入的新密码不一致`)
			return
		}
		const body = await submit(event, '/password', {
			current: text(form, 'current'),
			password,
		})
		if (body === null) return
		setMe({
			account: { ...account, passwordChangedAt: new Date().toISOString() },
			passwordMin: me?.passwordMin ?? 8,
		})
		setEditing(null)
		setDone(t`密码已修改，其他设备已退出`)
		void revalidator.revalidate()
	}

	async function deleteAccount(event: FormEvent<HTMLFormElement>) {
		const form = new FormData(event.currentTarget)
		const body = await submit(event, '/delete', { password: text(form, 'password') })
		// The session is gone: a full load shows the forum signed out.
		if (body !== null) window.location.assign('/')
	}

	const actions = (label: ReactNode, tone: 'primary' | 'danger' = 'primary') => (
		<div className="flex justify-end gap-2">
			<Button tone="ghost" onPress={() => open(null)} isDisabled={busy}>
				<Trans>取消</Trans>
			</Button>
			<Button tone={tone} type="submit" isPending={busy}>
				{label}
			</Button>
		</div>
	)

	return (
		<section aria-labelledby="account-settings-heading">
			<SectionLabel>
				<span id="account-settings-heading">
					<Trans>登录账号</Trans>
				</span>
			</SectionLabel>
			<Panel className="divide-line flex flex-col divide-y">
				{done !== undefined && (
					<div className="px-4 py-3">
						<Notice tone="success">{done}</Notice>
					</div>
				)}

				{editing === 'email' ? (
					<form className="flex flex-col gap-3 px-4 py-3" onSubmit={(e) => void changeEmail(e)}>
						<FormError message={error} />
						<TextInputField
							name="email"
							type="email"
							label={t`新邮箱`}
							hint={t`更换邮箱后，需前往新邮箱点击验证链接确认后才能恢复全部权限。`}
							autoComplete="email"
							required
							maxLength={254}
							defaultValue={account.email}
							autoFocus
						/>
						<TextInputField
							name="password"
							type="password"
							label={t`当前密码`}
							autoComplete="current-password"
							required
							maxLength={256}
						/>
						{actions(<Trans>保存</Trans>)}
					</form>
				) : (
					<Row label={t`邮箱`}>
						<span className="text-ink min-w-0 flex-1 truncate">
							{account.email}
							{account.emailVerified === false && (
								<span className="text-warning text-meta ml-2">
									<Trans>未验证</Trans>
								</span>
							)}
						</span>
						<Button tone="ghost" size="sm" onPress={() => open('email')}>
							<Trans>更换</Trans>
						</Button>
					</Row>
				)}

				{editing === 'password' ? (
					<form className="flex flex-col gap-3 px-4 py-3" onSubmit={(e) => void changePassword(e)}>
						<FormError message={error} />
						<p className="text-ink-weak text-meta">
							<Trans>修改密码后，其他已登录设备将自动退出登录。</Trans>
						</p>
						<TextInputField
							name="current"
							type="password"
							label={t`当前密码`}
							autoComplete="current-password"
							required
							maxLength={256}
							autoFocus
						/>
						<TextInputField
							name="password"
							type="password"
							label={t`新密码`}
							hint={t`至少 ${passwordMin} 个字符`}
							autoComplete="new-password"
							required
							minLength={passwordMin}
							maxLength={256}
						/>
						<TextInputField
							name="confirmPassword"
							type="password"
							label={t`确认新密码`}
							autoComplete="new-password"
							required
							minLength={passwordMin}
							maxLength={256}
						/>
						{actions(<Trans>修改密码</Trans>)}
					</form>
				) : (
					<Row label={t`密码`}>
						<span className="text-ink-weak min-w-0 flex-1 text-meta">
							<Trans>修改于</Trans> <Timestamp iso={account.passwordChangedAt} />
						</span>
						<Button tone="ghost" size="sm" onPress={() => open('password')}>
							<Trans>修改</Trans>
						</Button>
					</Row>
				)}

				{editing === 'delete' ? (
					<form className="flex flex-col gap-3 px-4 py-3" onSubmit={(e) => void deleteAccount(e)}>
						<p className="text-ink">
							<Trans>注销后不可恢复，已发内容将匿名保留。</Trans>
						</p>
						<FormError message={error} />
						<TextInputField
							name="password"
							type="password"
							label={t`当前密码`}
							autoComplete="current-password"
							required
							maxLength={256}
							autoFocus
						/>
						{actions(<Trans>注销账号</Trans>, 'danger')}
					</form>
				) : (
					<div className="flex justify-end px-4 py-2">
						<Button tone="ghost" size="sm" className="text-danger" onPress={() => open('delete')}>
							<Trans>注销账号</Trans>
						</Button>
					</div>
				)}
			</Panel>
		</section>
	)
}

function Row({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className="flex min-h-12 items-center gap-3 px-4 py-2">
			<span className="text-ink-weak min-w-20 shrink-0 text-meta sm:w-24">{label}</span>
			{children}
		</div>
	)
}
