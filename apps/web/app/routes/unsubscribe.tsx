import { t as tm } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { data, Form, Link, useNavigation } from 'react-router'

import type { Route } from './+types/unsubscribe'
import { Button, FormError, Notice } from '@pluxum/ui'
import { call, forumApi } from '../lib/forum-api.server'
import { i18nOfRoot } from '../lib/i18n'
import { defineStage } from '../lib/stage'
import { pageTitle } from '../lib/site'

const MAIL_EXT_ID = 'forum-mail'

type Scope = 'mail' | 'digest'

export const handle = defineStage({ layer: 'page' })

export function meta({ matches }: Route.MetaArgs): Route.MetaDescriptors {
	const title = tm(i18nOfRoot(matches[0].loaderData))`退订邮件`
	return [
		{ title: pageTitle(matches[0].loaderData, title) },
		{ name: 'robots', content: 'noindex' },
	]
}

const tokenOf = (request: Request) => new URL(request.url).searchParams.get('token') ?? ''

// Opening the link only asks: mail scanners and link prefetchers open links too.
export async function loader({ request }: Route.LoaderArgs) {
	const token = tokenOf(request)
	if (token === '') return { scope: null }
	const checked = await call<{ scope: Scope | null }>(
		request,
		`/ext/${MAIL_EXT_ID}/unsubscribe-check?${new URLSearchParams({ token })}`,
	)
	return { scope: checked.ok ? checked.value.scope : null }
}

type ActionResponse = Readonly<{ error?: string; done?: boolean }>

/** The page's own button, and the one-click POST a mail client sends to the same URL (RFC 8058). */
export async function action({ request }: Route.ActionArgs) {
	const result = await forumApi.extAction(request, MAIL_EXT_ID, 'unsubscribe', {
		token: tokenOf(request),
	})
	if (!result.ok) {
		const failure: ActionResponse = { error: result.error.message }
		return data(failure, { status: result.status })
	}
	const response: ActionResponse = { done: true }
	return response
}

export default function UnsubscribeRoute({ loaderData, actionData }: Route.ComponentProps) {
	const { t } = useLingui()
	const busy = useNavigation().state === 'submitting'
	const { scope } = loaderData
	return (
		<div className="mx-auto flex w-full max-w-sm flex-col gap-4 px-4 py-6">
			<h1 className="text-ink-strong text-center text-[20px] leading-snug font-bold">
				{t`退订邮件`}
			</h1>
			{actionData?.done === true ? (
				<Notice tone="success">
					<Trans>已退订。想重新接收时，可以在个人主页的设置里打开。</Trans>
				</Notice>
			) : scope === null ? (
				<Notice tone="danger">
					<Trans>退订链接无效。登录后可以在个人主页的设置里关闭邮件。</Trans>
				</Notice>
			) : (
				<Form method="post" className="flex flex-col gap-4">
					<p className="text-ink text-center">
						{scope === 'digest'
							? t`退订后不再收到每周摘要，通知邮件不受影响。`
							: t`退订后不再收到通知邮件，每周摘要不受影响。`}
					</p>
					<FormError message={actionData?.error} />
					<Button type="submit" tone="primary" isPending={busy} isDisabled={busy} fullWidth>
						<Trans>确认退订</Trans>
					</Button>
				</Form>
			)}
			<Link viewTransition to="/" className="text-ink-weak hover:text-ink-strong text-meta">
				<Trans>返回首页</Trans>
			</Link>
		</div>
	)
}
