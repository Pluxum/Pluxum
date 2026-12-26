import { localizedCategory } from '@pluxum/domain'
import { X } from 'lucide-react'
import { useState } from 'react'
import { data, Form, redirect, useNavigation, useRouteLoaderData } from 'react-router'
import { t as tm } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'

import type { Route } from './+types/thread-new'
import { Composer } from '../components/composer/composer'
import { LeaveGuard } from '../components/leave-guard'
import {
	Button,
	ButtonLink,
	FormError,
	PageHeader,
	Panel,
	NativeSelect,
	TextInputField,
} from '@pluxum/ui'
import { attachBounty } from '../lib/bounty.server'
import { ComposerOptionsProvider, useComposerOptions } from '../lib/composer-options'
import { isDraftsAvailable } from '../lib/drafts'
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
		{
			title: pageTitle(
				matches[0].loaderData,
				tm(i18n)`发布主题`,
				loaderData && localizedCategory(loaderData.category, i18n.locale).name,
			),
		},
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
	const anonymous = textField(form, 'anonymous') === '1'
	const scheduleAt = textField(form, 'scheduleAt').trim()
	if (scheduleAt !== '') {
		const scheduled = await forumApi.extAction(request, 'forum-schedule', 'create', {
			kind: 'thread',
			categoryId: category.id,
			title,
			body,
			scheduledAt: scheduleAt,
			anonymous,
		})
		if (!scheduled.ok) return data({ error: scheduled.error.message }, { status: scheduled.status })
		return redirect(`/c/${category.slug}?scheduled=1`)
	}
	const capsuleUnlockAt = textField(form, 'capsuleUnlockAt').trim()
	if (capsuleUnlockAt !== '') {
		const capsule = await forumApi.extAction(request, 'forum-schedule', 'create-capsule', {
			categoryId: category.id,
			title,
			body,
			unlockAt: capsuleUnlockAt,
			anonymous,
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
	const result = await forumApi.createThread(request, {
		categoryId: category.id,
		title,
		body,
		anonymous,
	})
	if (!result.ok) return data({ error: result.error.message }, { status: result.status })
	const attachErrors = (
		await Promise.all([
			attachPoll(request, form, result.value.id),
			attachLive(request, form, result.value.id),
			attachBounty(request, form, result.value.id),
		])
	).filter((msg): msg is string => msg !== null && msg !== '')
	const warning = attachErrors.length > 0 ? '?attachWarning=1' : ''
	return redirect(`/c/${category.slug}/t/${result.value.ref}${warning}`)
}

export default function ThreadNew({ loaderData, actionData }: Route.ComponentProps) {
	const { t, i18n } = useLingui()
	const { category } = loaderData
	const limits = useRouteLoaderData<typeof rootLoader>('root')?.meta?.limits
	// This one (the loader checked it), and every other board the viewer may start a thread in.
	const stageBoards = useRouteLoaderData<typeof forumStageLoader>('routes/forum-stage')?.categories
	const boards = stageBoards?.filter(
		(board) => board.id === category.id || board.can.createThread,
	) ?? [category]
	const submitting = useNavigation().state === 'submitting'
	const [title, setTitle] = useState('')
	const [body, setBody] = useState('')
	const unsavedWithoutDrafts =
		!submitting && !isDraftsAvailable() && (title.trim() !== '' || body.trim() !== '')
	return (
		<div className="mx-auto max-w-[860px]">
			<LeaveGuard dirty={unsavedWithoutDrafts} onDiscard={() => {}} />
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
				<ComposerOptionsProvider>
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
										{localizedCategory(board, i18n.locale).name}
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
							onValueChange={setTitle}
						/>
						<Composer
							label={t`内容`}
							required
							maxLength={limits?.postBodyMax}
							rows={12}
							busy={submitting}
							draftKey="topic"
							opening
							openingKind="topic"
							onValueChange={setBody}
						/>
						<div className="flex justify-end gap-2">
							<ButtonLink to={`/c/${category.slug}`} tone="ghost">
								<Trans>取消</Trans>
							</ButtonLink>
							<ThreadNewSubmitButton submitting={submitting} />
						</div>
					</Form>
				</ComposerOptionsProvider>
			</Panel>
		</div>
	)
}

function ThreadNewSubmitButton({ submitting }: { submitting: boolean }) {
	const { t } = useLingui()
	const { scheduleMode } = useComposerOptions()
	const label =
		scheduleMode === 'scheduled'
			? t`定时发布`
			: scheduleMode === 'capsule'
				? t`发布时间胶囊`
				: t({ message: '发布', context: 'verb' })
	return (
		<Button type="submit" tone="primary" isPending={submitting}>
			{label}
		</Button>
	)
}
