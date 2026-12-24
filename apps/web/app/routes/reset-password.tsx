import { t as tm } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import { data, Form, Link, redirect, useNavigation } from 'react-router'

import type { Route } from './+types/reset-password'
import { Button, ButtonLink, FormError, Notice, TextInputField } from '@pluxum/ui'
import { accountsCall, textField, type AccountOptions } from '../lib/forum-api.server'
import { i18nOfRoot } from '../lib/i18n'
import { i18nFromRequest } from '../lib/i18n.server'
import { safeReturnTo } from '../lib/login'
import { defineStage } from '../lib/stage'
import { pageTitle } from '../lib/site'

export const handle = defineStage({ layer: 'page' })

const TOKEN = /^[\w-]{43}$/

export function meta({ matches }: Route.MetaArgs): Route.MetaDescriptors {
	const title = tm(i18nOfRoot(matches[0].loaderData))`重设密码`
	return [
		{ title: pageTitle(matches[0].loaderData, title) },
		{ name: 'robots', content: 'noindex' },
	]
}

export async function loader({ request }: Route.LoaderArgs) {
	const url = new URL(request.url)
	const raw = url.searchParams.get('token')
	const malformedToken = raw !== null && !TOKEN.test(raw)
	const token = raw !== null && TOKEN.test(raw) ? raw : null
	const returnTo = safeReturnTo(url.searchParams.get('returnTo'))
	const { result } = await accountsCall<AccountOptions>(request, '/options')
	return {
		token,
		malformedToken,
		returnTo,
		passwordMin: result.ok ? result.value.passwordMin : 8,
		optionsFailed: !result.ok,
		// Mail is needed to ask for a link here; a link from an administrator works without it.
		canRequest: result.ok && result.value.reset,
	}
}

type ActionResponse = Readonly<{ error?: string; sent?: boolean }>

export async function action({ request }: Route.ActionArgs) {
	const form = await request.formData()
	const intent = textField(form, 'intent')
	const returnTo = safeReturnTo(textField(form, 'returnTo'))
	if (intent === 'request') {
		const { result } = await accountsCall(request, '/reset-request', {
			email: textField(form, 'email'),
		})
		const response: ActionResponse = result.ok ? { sent: true } : { error: result.error.message }
		return data(response, { status: result.ok ? 200 : result.status })
	}
	if (intent === 'reset') {
		const password = textField(form, 'password')
		const confirmPassword = textField(form, 'confirmPassword')
		if (password !== confirmPassword) {
			const failure: ActionResponse = {
				error: tm(await i18nFromRequest(request))`两次输入的密码不一致`,
			}
			return data(failure, { status: 400 })
		}
		const { result, setCookie } = await accountsCall(request, '/reset', {
			token: textField(form, 'token'),
			password,
		})
		if (!result.ok) {
			const failure: ActionResponse = { error: result.error.message }
			return data(failure, { status: result.status })
		}
		return redirect(
			returnTo,
			setCookie === null ? undefined : { headers: { 'set-cookie': setCookie } },
		)
	}
	const failure: ActionResponse = { error: tm(await i18nFromRequest(request))`不支持的操作` }
	return data(failure, { status: 400 })
}

export default function ResetPasswordRoute({ loaderData, actionData }: Route.ComponentProps) {
	const { t } = useLingui()
	const { token, malformedToken, returnTo, passwordMin, canRequest } = loaderData
	const [clientError, setClientError] = useState<string | undefined>(undefined)
	const busy = useNavigation().state === 'submitting'
	const backQs = returnTo !== '/' ? `?returnTo=${encodeURIComponent(returnTo)}` : ''

	return (
		<div className="mx-auto flex w-full max-w-sm flex-col gap-4 px-4 py-6">
			<h1 className="text-ink-strong text-center text-[20px] leading-snug font-bold">
				{t`重设密码`}
			</h1>
			{token !== null ? (
				<Form
					method="post"
					className="flex flex-col gap-4"
					onSubmit={(event) => {
						const form = new FormData(event.currentTarget)
						if (form.get('password') !== form.get('confirmPassword')) {
							event.preventDefault()
							setClientError(t`两次输入的密码不一致`)
							return
						}
						setClientError(undefined)
					}}
				>
					<input type="hidden" name="intent" value="reset" />
					<input type="hidden" name="token" value={token} />
					<input type="hidden" name="returnTo" value={returnTo} />
					<TextInputField
						name="password"
						type="password"
						label={t`新密码`}
						hint={t`至少 ${passwordMin} 个字符`}
						autoComplete="new-password"
						required
						minLength={passwordMin}
						maxLength={256}
						autoFocus
						onValueChange={() => {
							if (clientError !== undefined) setClientError(undefined)
						}}
					/>
					<TextInputField
						name="confirmPassword"
						type="password"
						label={t`确认新密码`}
						autoComplete="new-password"
						required
						minLength={passwordMin}
						maxLength={256}
						onValueChange={() => {
							if (clientError !== undefined) setClientError(undefined)
						}}
					/>
					<FormError message={clientError ?? actionData?.error} />
					<Button type="submit" tone="primary" isPending={busy} isDisabled={busy} fullWidth>
						<Trans>设置新密码</Trans>
					</Button>
				</Form>
			) : malformedToken ? (
				<div className="flex flex-col gap-3">
					<Notice tone="danger">
						<Trans>重设链接格式无效或已损坏，请确认链接完整后重试或重新申请。</Trans>
					</Notice>
					{canRequest && (
						<ButtonLink to={`/reset-password${backQs}`} tone="secondary" className="w-full">
							<Trans>重新请求重设链接</Trans>
						</ButtonLink>
					)}
				</div>
			) : actionData?.sent === true ? (
				<Notice tone="success">
					<Trans>若邮箱已注册，重设链接已发送。</Trans>
				</Notice>
			) : canRequest ? (
				<Form method="post" className="flex flex-col gap-4">
					<input type="hidden" name="intent" value="request" />
					<TextInputField
						name="email"
						type="email"
						label={t`邮箱`}
						autoComplete="email"
						required
						maxLength={254}
						autoFocus
					/>
					<FormError message={actionData?.error} />
					<Button type="submit" tone="primary" isPending={busy} isDisabled={busy} fullWidth>
						<Trans>发送重设链接</Trans>
					</Button>
				</Form>
			) : loaderData.optionsFailed ? (
				<div className="flex flex-col gap-3">
					<FormError message={t`服务暂时不可用，请稍后重试。`} />
					<Button tone="secondary" onPress={() => window.location.reload()}>
						<Trans>重试</Trans>
					</Button>
				</div>
			) : (
				<Notice tone="info">
					<Trans>未配置邮件，请联系管理员重设。</Trans>
				</Notice>
			)}
			<Link
				viewTransition
				to={`/login${backQs}`}
				className="text-ink-weak hover:text-ink-strong text-meta"
			>
				<Trans>返回登录</Trans>
			</Link>
		</div>
	)
}
