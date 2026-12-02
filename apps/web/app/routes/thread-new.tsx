import { X } from 'lucide-react'
import { data, Form, redirect, useNavigation, useRouteLoaderData } from 'react-router'
import { t as tm } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'

import type { Route } from './+types/thread-new'
import { Composer } from '../components/composer/composer'
import { Button, ButtonLink } from '../components/ui/button'
import { FormError, PageHeader, Panel } from '../components/ui/display'
import { NativeSelect, TextInputField } from '../components/ui/field'
import { attachAnonymous } from '../lib/anonymous.server'
import { attachBounty } from '../lib/bounty.server'
import { forumApi, orThrow, textField } from '../lib/forum-api.server'
import { attachLive } from '../lib/live.server'
import { attachPoll } from '../lib/polls.server'
import { i18nOfRoot } from '../lib/i18n'
import { i18nFromRequest } from '../lib/i18n.server'
import { defineStage } from '../lib/stage'
import type { loader as rootLoader } from '../root'
import type { loader as forumStageLoader } from './forum-stage'
import { pageTitle } from '../lib/site'

export const handle = defineStage({ layer: 'detail' })

export function meta({ loaderData, matches }: Route.MetaArgs): Route.MetaDescriptors {
	const i18n = i18nOfRoot(matches[0].loaderData)
	return [
		{ title: pageTitle(matches[0].loaderData, tm(i18n)`发布主题`, loaderData?.category.name) },
	]
}

export async function loader({ request, params }: Route.LoaderArgs) {
	const { category, can } = orThrow(await forumApi.categoryThreads(request, params.slug))
	if (!can.createThread) {
		throw data(tm(await i18nFromRequest(request))`无权在此版块发帖`, {
			status: 403,
		})
	}
	return { category }
}

export async function action({ request, params }: Route.ActionArgs) {
	const form = await request.formData()
	const title = textField(form, 'title')
	const body = textField(form, 'body')
	// The form's pick, else the URL's; the API checks the visitor may post there.
	const slug = textField(form, 'category').trim() || params.slug
	const { category } = orThrow(await forumApi.categoryThreads(request, slug))
	const scheduleAt = textField(form, 'scheduleAt').trim()
	if (scheduleAt !== '') {
		const scheduled = await forumApi.extAction(request, 'forum-schedule', 'create', {
			kind: 'thread',
			categoryId: category.id,
			title,
			body,
			scheduledAt: scheduleAt,
		})
		if (!scheduled.ok) return data({ error: scheduled.error.message }, { status: scheduled.status })
		return redirect(`/c/${category.slug}`)
	}
	const capsuleUnlockAt = textField(form, 'capsuleUnlockAt').trim()
	if (capsuleUnlockAt !== '') {
		const capsule = await forumApi.extAction(request, 'forum-schedule', 'create-capsule', {
			categoryId: category.id,
			title,
			body,
			unlockAt: capsuleUnlockAt,
		})
		if (!capsule.ok) return data({ error: capsule.error.message }, { status: capsule.status })
		const val = capsule.value
		const threadRef =
			typeof val === 'object' &&
			val !== null &&
			'threadRef' in val &&
			typeof val.threadRef === 'string'
				? val.threadRef
				: ''
		return redirect(threadRef !== '' ? `/c/${category.slug}/t/${threadRef}` : `/c/${category.slug}`)
	}
	const result = await forumApi.createThread(request, { categoryId: category.id, title, body })
	if (!result.ok) return data({ error: result.error.message }, { status: result.status })
	// A refused poll leaves the thread standing; its author can add it from the post's menu.
	await Promise.all([
		attachPoll(request, form, result.value.id),
		attachLive(request, form, result.value.id),
		attachAnonymous(request, form, result.value.id),
		attachBounty(request, form, result.value.id),
	])
	return redirect(`/c/${category.slug}/t/${result.value.ref}`)
}

export default function ThreadNew({ loaderData, actionData }: Route.ComponentProps) {
	const { t } = useLingui()
	const { category } = loaderData
	const limits = useRouteLoaderData<typeof rootLoader>('root')?.meta?.limits
	// This one (the loader checked it), and every other board the viewer may start a thread in.
	const stageBoards = useRouteLoaderData<typeof forumStageLoader>('routes/forum-stage')?.categories
	const boards = stageBoards?.filter(
		(board) => board.id === category.id || board.can.createThread,
	) ?? [category]
	const submitting = useNavigation().state === 'submitting'
	return (
		<div className="mx-auto max-w-[860px]">
			<PageHeader
				title={t`发布主题`}
				actions={
					<ButtonLink
						to={`/c/${category.slug}`}
						tone="ghost"
						aria-label={t`关闭发布主题`}
						title={t`关闭发布主题`}
						className="button--icon-only"
					>
						<X aria-hidden />
					</ButtonLink>
				}
			/>
			<Panel as="section" className="p-4">
				<Form method="post" className="flex flex-col gap-4">
					<FormError message={actionData?.error} />
					{/* Picked here, not by changing the URL, so a change keeps what is written. */}
					<label className="flex flex-col gap-1">
						<span className="label">
							<Trans>版块</Trans>
						</span>
						<NativeSelect key={category.slug} name="category" defaultValue={category.slug}>
							{boards.map((board) => (
								<option key={board.id} value={board.slug}>
									{board.name}
								</option>
							))}
						</NativeSelect>
					</label>
					<TextInputField
						name="title"
						label={t`标题`}
						required
						maxLength={limits?.threadTitleMax}
						placeholder={t`输入标题`}
						autoFocus
						draftKey="topic:title"
					/>
					<Composer
						label={t`内容`}
						required
						maxLength={limits?.postBodyMax}
						rows={12}
						draftKey="topic"
						opening
						openingKind="topic"
					/>
					<div className="flex justify-end gap-2">
						<ButtonLink to={`/c/${category.slug}`} tone="ghost">
							<Trans>取消</Trans>
						</ButtonLink>
						<Button type="submit" tone="primary" isPending={submitting}>
							<Trans context="verb">发布</Trans>
						</Button>
					</div>
				</Form>
			</Panel>
		</div>
	)
}
