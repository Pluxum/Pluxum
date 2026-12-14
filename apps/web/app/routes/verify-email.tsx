import { t as tm } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { useEffect } from 'react'
import { data, Form, Link, useNavigation, useRevalidator, useRouteLoaderData } from 'react-router'

import type { Route } from './+types/verify-email'
import { Button } from '../components/ui/button'
import { FormError, Notice, PageHeader } from '../components/ui/display'
import { accountsCall, textField } from '../lib/forum-api.server'
import { i18nOfRoot } from '../lib/i18n'
import { useResendVerification } from '../lib/resend-verification'
import { defineStage } from '../lib/stage'
import { pageTitle } from '../lib/site'
import type { loader as rootLoader } from '../root'

export const handle = defineStage({ layer: 'page' })

const TOKEN = /^[\w-]{43}$/

export function meta({ matches }: Route.MetaArgs): Route.MetaDescriptors {
	const title = tm(i18nOfRoot(matches[0].loaderData))`验证邮箱`
	return [
		{ title: pageTitle(matches[0].loaderData, title) },
		{ name: 'robots', content: 'noindex' },
	]
}

// Confirming waits for a click: mail scanners and link prefetchers open links too.
export function loader({ request }: Route.LoaderArgs) {
	const raw = new URL(request.url).searchParams.get('token')
	return { token: raw !== null && TOKEN.test(raw) ? raw : null }
}

type ActionResponse = Readonly<{ error?: string; verified?: boolean }>

export async function action({ request }: Route.ActionArgs) {
	const form = await request.formData()
	const { result } = await accountsCall(request, '/verify', { token: textField(form, 'token') })
	if (!result.ok) {
		const failure: ActionResponse = { error: result.error.message }
		return data(failure, { status: result.status })
	}
	const response: ActionResponse = { verified: true }
	return response
}

export default function VerifyEmailRoute({ loaderData, actionData }: Route.ComponentProps) {
	const { t } = useLingui()
	const user = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer.user ?? null
	const revalidator = useRevalidator()
	const busy = useNavigation().state === 'submitting'
	const {
		resend,
		busy: resending,
		cooldown,
		sent: resendSent,
		error: resendError,
	} = useResendVerification()

	useEffect(() => {
		if (actionData?.verified === true) {
			void revalidator.revalidate()
		}
	}, [actionData?.verified, revalidator])

	const resendMessage = resendSent ? t`新的验证邮件已发送，请查收邮箱。` : undefined

	return (
		<>
			<PageHeader title={t`验证邮箱`} bar={false} />
			<div className="mx-auto flex w-full max-w-sm flex-col gap-4 px-4 py-6">
				{actionData?.verified === true ? (
					<Notice tone="success">
						<Trans>邮箱已验证</Trans>
					</Notice>
				) : loaderData.token === null ? (
					<div className="flex flex-col gap-3">
						<Notice tone="danger">
							<Trans>验证链接无效或缺少验证令牌。</Trans>
						</Notice>
						{user !== null && (
							<Button
								tone="secondary"
								isPending={resending}
								isDisabled={cooldown > 0}
								onPress={() => void resend()}
								fullWidth
							>
								{cooldown > 0 ? t`重发验证邮件（${cooldown}s）` : t`重新发送验证邮件`}
							</Button>
						)}
						{resendMessage !== undefined && <Notice tone="success">{resendMessage}</Notice>}
						<FormError message={resendError} />
					</div>
				) : (
					<Form method="post" className="flex flex-col gap-4">
						<input type="hidden" name="token" value={loaderData.token} />
						<FormError message={actionData?.error} />
						<Button type="submit" tone="primary" isPending={busy} isDisabled={busy} fullWidth>
							<Trans>确认验证邮箱</Trans>
						</Button>
						{actionData?.error !== undefined && user !== null && (
							<Button
								type="button"
								tone="secondary"
								isPending={resending}
								isDisabled={cooldown > 0}
								onPress={() => void resend()}
								fullWidth
							>
								{cooldown > 0 ? t`重发验证邮件（${cooldown}s）` : t`重新发送验证邮件`}
							</Button>
						)}
						{resendMessage !== undefined && <Notice tone="success">{resendMessage}</Notice>}
						<FormError message={resendError} />
					</Form>
				)}
				<div className="text-ink-weak flex flex-wrap items-center justify-between gap-2 text-meta">
					<Link viewTransition to="/" className="hover:text-ink-strong">
						<Trans>返回首页</Trans>
					</Link>
					{user !== null && (
						<Link
							viewTransition
							to={`/u/${user.handle}?tab=settings&section=security`}
							className="hover:text-ink-strong"
						>
							<Trans>更换邮箱</Trans>
						</Link>
					)}
				</div>
			</div>
		</>
	)
}
