import { t as tm } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { LogIn } from 'lucide-react'
import { useState } from 'react'
import { data, Form, Link, redirect, useNavigation } from 'react-router'

import type { Route } from './+types/login'
import { Button, ButtonAnchor, EmptyState, FormError, TextInputField } from '@pluxum/ui'
import {
	accountsCall,
	forumApi,
	orThrow,
	textField,
	type AccountOptions,
} from '../lib/forum-api.server'
import { i18nOfRoot } from '../lib/i18n'
import { i18nFromRequest } from '../lib/i18n.server'
import { safeReturnTo } from '../lib/login'
import { defineStage } from '../lib/stage'
import { pageTitle } from '../lib/site'

export const handle = defineStage({ layer: 'page' })

type Mode = 'login' | 'register'

function modeOf(url: URL): Mode {
	return url.searchParams.get('mode') === 'register' ? 'register' : 'login'
}

export function meta({ matches, loaderData }: Route.MetaArgs): Route.MetaDescriptors {
	const i18n = i18nOfRoot(matches[0].loaderData)
	const title = loaderData?.mode === 'register' ? tm(i18n)`注册` : tm(i18n)`登录`
	return [
		{ title: pageTitle(matches[0].loaderData, title) },
		{ name: 'robots', content: 'noindex' },
	]
}

export async function loader({ request }: Route.LoaderArgs) {
	const url = new URL(request.url)
	const returnTo = safeReturnTo(url.searchParams.get('returnTo'))
	const forumMeta = orThrow(await forumApi.meta(request))
	if (forumMeta.viewer.user !== null) throw redirect(returnTo)
	const providerLabel = forumMeta.auth.providerLabel
	const providerHref = forumMeta.auth.provider
		? `/api/forum/auth/login?returnTo=${encodeURIComponent(returnTo)}`
		: null
	// Without password login this page has nothing of its own: the provider is the way in.
	if (!forumMeta.auth.password && providerHref !== null) throw redirect(providerHref)
	const optionsResult = forumMeta.auth.password
		? await accountsCall<AccountOptions>(request, '/options').then(({ result }) => result)
		: null
	const options: AccountOptions | null = optionsResult?.ok ? optionsResult.value : null
	const optionsFailed = optionsResult !== null && !optionsResult.ok
	const refused = url.searchParams.get('refused')
	const mode = options?.registration === true ? modeOf(url) : 'login'
	return { returnTo, providerHref, providerLabel, options, optionsFailed, refused, mode }
}

type ActionResponse = Readonly<{ error: string }>

export async function action({ request }: Route.ActionArgs) {
	const form = await request.formData()
	const returnTo = safeReturnTo(textField(form, 'returnTo'))
	const intent = textField(form, 'intent')
	const email = textField(form, 'email')
	const password = textField(form, 'password')
	const confirmPassword = textField(form, 'confirmPassword')
	if (intent === 'register' && password !== confirmPassword) {
		const failure: ActionResponse = {
			error: tm(await i18nFromRequest(request))`两次输入的密码不一致`,
		}
		return data(failure, { status: 400 })
	}
	const call =
		intent === 'register'
			? accountsCall<{ userId: string }>(request, '/register', {
					email,
					password,
					displayName: textField(form, 'displayName'),
				})
			: intent === 'login'
				? accountsCall<{ userId: string }>(request, '/login', { email, password })
				: null
	if (call === null) {
		const failure: ActionResponse = { error: tm(await i18nFromRequest(request))`不支持的操作` }
		return data(failure, { status: 400 })
	}
	const { result, setCookie } = await call
	if (!result.ok) {
		const failure: ActionResponse = { error: result.error.message }
		return data(failure, { status: result.status })
	}
	return redirect(
		returnTo,
		setCookie === null ? undefined : { headers: { 'set-cookie': setCookie } },
	)
}

export default function LoginRoute({ loaderData, actionData }: Route.ComponentProps) {
	const { t } = useLingui()
	const { returnTo, providerHref, providerLabel, options, optionsFailed, refused, mode } =
		loaderData
	const [clientError, setClientError] = useState<string | undefined>(undefined)
	const navigation = useNavigation()
	const busy = navigation.state === 'submitting'
	const register = mode === 'register'
	const title = register ? t`注册` : t`登录`
	const back = `returnTo=${encodeURIComponent(returnTo)}`
	const passwordMin = options?.passwordMin
	const refusedMessage =
		refused === 'ban.cannot_sign_in'
			? t`该账号当前已被封禁，暂时无法登录。`
			: refused
				? t`登录被拒绝，请重试或联系管理员。`
				: undefined

	if (options === null) {
		return (
			<div className="mx-auto flex w-full max-w-sm flex-col gap-4 px-4 py-6">
				<h1 className="text-ink-strong text-center text-[20px] leading-snug font-bold">{title}</h1>
				{refusedMessage && <FormError message={refusedMessage} />}
				{optionsFailed ? (
					<div className="flex flex-col items-center gap-3">
						<FormError message={t`登录服务暂时不可用，请稍后重试。`} />
						<Button tone="secondary" onPress={() => window.location.reload()}>
							<Trans>重试</Trans>
						</Button>
					</div>
				) : providerHref !== null ? (
					<ButtonAnchor href={providerHref} tone="primary" className="w-full">
						{providerLabel ?? <Trans>用外部账号登录</Trans>}
					</ButtonAnchor>
				) : (
					<EmptyState icon={LogIn} title={t`登录尚未配置`} />
				)}
			</div>
		)
	}

	const errorMessage = clientError ?? actionData?.error ?? refusedMessage

	return (
		<div className="mx-auto flex w-full max-w-sm flex-col gap-5 px-4 py-6">
			<h1 className="text-ink-strong text-center text-[20px] leading-snug font-bold">{title}</h1>
			<Form
				method="post"
				className="flex flex-col gap-4"
				onSubmit={(event) => {
					if (!register) {
						setClientError(undefined)
						return
					}
					const form = new FormData(event.currentTarget)
					if (form.get('password') !== form.get('confirmPassword')) {
						event.preventDefault()
						setClientError(t`两次输入的密码不一致`)
						return
					}
					setClientError(undefined)
				}}
			>
				<input type="hidden" name="intent" value={mode} />
				<input type="hidden" name="returnTo" value={returnTo} />
				<TextInputField
					name="email"
					type="email"
					label={t`邮箱`}
					autoComplete="email"
					required
					maxLength={254}
					autoFocus
				/>
				{register && (
					<TextInputField
						name="displayName"
						label={t`昵称`}
						autoComplete="nickname"
						required
						maxLength={40}
					/>
				)}
				<TextInputField
					name="password"
					type="password"
					label={t`密码`}
					hint={register && passwordMin !== undefined ? t`至少 ${passwordMin} 个字符` : undefined}
					autoComplete={register ? 'new-password' : 'current-password'}
					required
					minLength={register ? options.passwordMin : undefined}
					maxLength={256}
					onValueChange={() => {
						if (clientError !== undefined) setClientError(undefined)
					}}
				/>
				{register && (
					<TextInputField
						name="confirmPassword"
						type="password"
						label={t`确认密码`}
						autoComplete="new-password"
						required
						minLength={options.passwordMin}
						maxLength={256}
						onValueChange={() => {
							if (clientError !== undefined) setClientError(undefined)
						}}
					/>
				)}
				<FormError message={errorMessage} />
				<Button type="submit" tone="primary" isPending={busy} isDisabled={busy} fullWidth>
					{title}
				</Button>
			</Form>
			<div className="text-ink-weak flex flex-wrap items-center justify-between gap-2 text-meta">
				{options.registration &&
					(register ? (
						<Link
							viewTransition
							to={`/login?${back}`}
							onClick={() => setClientError(undefined)}
							className="hover:text-ink-strong"
						>
							<Trans>已有账号？登录</Trans>
						</Link>
					) : (
						<Link
							viewTransition
							to={`/login?mode=register&${back}`}
							onClick={() => setClientError(undefined)}
							className="hover:text-ink-strong"
						>
							<Trans>没有账号？注册</Trans>
						</Link>
					))}
				{!register && options.reset && (
					<Link viewTransition to={`/reset-password?${back}`} className="hover:text-ink-strong">
						<Trans>忘记密码</Trans>
					</Link>
				)}
			</div>
			{providerHref !== null && (
				<>
					<div className="flex items-center gap-3 text-meta text-ink-weak">
						<span className="border-line-soft flex-1 border-t" />
						<span>
							<Trans>或</Trans>
						</span>
						<span className="border-line-soft flex-1 border-t" />
					</div>
					{/* A document navigation: the API redirects to the identity provider. */}
					<ButtonAnchor href={providerHref} tone="secondary" className="w-full justify-center">
						{/* The operator's text (Pluxum Auth › 登录按钮文字) is shown as written. */}
						{providerLabel ?? <Trans>用外部账号登录</Trans>}
					</ButtonAnchor>
				</>
			)}
		</div>
	)
}
