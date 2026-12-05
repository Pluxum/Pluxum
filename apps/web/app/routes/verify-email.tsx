import { t as tm } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { data, Form, Link, useNavigation } from 'react-router'

import type { Route } from './+types/verify-email'
import { Button } from '../components/ui/button'
import { FormError, Notice, PageHeader } from '../components/ui/display'
import { accountsCall, invalidateForumCaches, textField } from '../lib/forum-api.server'
import { i18nOfRoot } from '../lib/i18n'
import { defineStage } from '../lib/stage'
import { pageTitle } from '../lib/site'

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
	invalidateForumCaches()
	const response: ActionResponse = { verified: true }
	return response
}

export default function VerifyEmailRoute({ loaderData, actionData }: Route.ComponentProps) {
	const { t } = useLingui()
	const busy = useNavigation().state === 'submitting'

	return (
		<>
			<PageHeader title={t`验证邮箱`} />
			<div className="mx-auto flex w-full max-w-sm flex-col gap-4 px-4 py-6">
				{actionData?.verified === true ? (
					<Notice tone="success">
						<Trans>邮箱已验证</Trans>
					</Notice>
				) : loaderData.token === null ? (
					<Notice tone="danger">
						<Trans>链接无效</Trans>
					</Notice>
				) : (
					<Form method="post" className="flex flex-col gap-4">
						<input type="hidden" name="token" value={loaderData.token} />
						<FormError message={actionData?.error} />
						<Button type="submit" tone="primary" isDisabled={busy} fullWidth>
							<Trans>验证</Trans>
						</Button>
					</Form>
				)}
				<Link viewTransition to="/" className="text-ink-weak hover:text-ink-strong text-meta">
					<Trans>返回首页</Trans>
				</Link>
			</div>
		</>
	)
}
