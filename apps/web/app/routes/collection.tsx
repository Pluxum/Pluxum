import { msg } from '@lingui/core/macro'
import { t as tm } from '@lingui/core/macro'
import { Modal } from '@heroui/react'
import { Bookmark, Lock, Pencil, Trash2, UserCheck, UserPlus, X } from 'lucide-react'
import { useState } from 'react'
import {
	data,
	Form,
	redirect,
	useFetcher,
	useLocation,
	useNavigation,
	useRouteLoaderData,
} from 'react-router'
import { Trans, useLingui } from '@lingui/react/macro'

import type { Route } from './+types/collection'
import { NoteCard } from '../components/forum/note-card'
import { ThreadRow } from '../components/forum/rows'
import {
	FoldListButton,
	StageLink,
	StageSplit,
	useOpenThreadRef,
	useStageLinks,
} from '../components/stage/stage'
import { Button, ButtonLink } from '../components/ui/button'
import {
	Crumbs,
	EmptyState,
	FormError,
	PageHeader,
	PaneBar,
	Panel,
	Tag,
} from '../components/ui/display'
import { TextInputField } from '../components/ui/field'
import { KeyboardScope } from '../components/ui/keyboard-scope'
import { ActionMenu, ConfirmDialog } from '../components/ui/overlay'
import { buildPageHref, Pager } from '../components/ui/pager'
import {
	COLLECTION_DESCRIPTION_MAX,
	COLLECTION_NAME_MAX,
	COLLECTIONS_EXT_ID,
} from '../lib/collections'
import { forumApi, orThrow, textField } from '../lib/forum-api.server'
import { i18nFromRequest } from '../lib/i18n.server'
import { pageTitle } from '../lib/site'
import {
	defineStage,
	isDetailPath,
	LIST_PAGE_PARAM,
	listPageOf,
	listShouldRevalidate,
} from '../lib/stage'
import type { loader as rootLoader } from '../root'

export const handle = defineStage({ layer: 'list', nav: true, backLabel: msg`返回列表` })

export function meta({ loaderData, matches }: Route.MetaArgs): Route.MetaDescriptors {
	const root = matches[0].loaderData
	if (!loaderData) return [{ title: pageTitle(root) }]
	const { collection } = loaderData
	return [
		{ title: pageTitle(root, collection.name) },
		...(collection.description === ''
			? []
			: [{ name: 'description', content: collection.description }]),
	]
}

/** A collection's page: 404 while Pluxum Collections is stopped, as for a private or unknown one. */
export async function loader({ request, params, url: location }: Route.LoaderArgs) {
	const url = new URL(location)
	return orThrow(
		await forumApi.collection(
			request,
			params.collectionId,
			listPageOf(url, isDetailPath(url.pathname)),
		),
	)
}

export const shouldRevalidate = listShouldRevalidate()

/** Renames, follows, removes items from, or deletes the collection (`intent`); the plugin decides who may. */
export async function action({ request, params }: Route.ActionArgs) {
	const form = await request.formData()
	const intent = textField(form, 'intent')
	const id = params.collectionId
	const actionName = intent === 'remove' ? 'save' : intent
	const payload =
		intent === 'update'
			? {
					id,
					name: textField(form, 'name'),
					description: textField(form, 'description'),
					public: form.get('public') === 'on',
				}
			: intent === 'follow'
				? { id, on: textField(form, 'on') === 'true' }
				: intent === 'delete'
					? { id }
					: intent === 'remove'
						? { collectionId: id, threadId: textField(form, 'threadId'), on: false }
						: null
	if (payload === null) {
		return data(
			{ error: tm(await i18nFromRequest(request))`请求内容无法解析。`, intent },
			{ status: 400 },
		)
	}
	const result = await forumApi.extAction(request, COLLECTIONS_EXT_ID, actionName, payload)
	if (!result.ok) {
		return data({ error: result.error.message, intent }, { status: result.status })
	}
	if (intent === 'delete') {
		const viewer = orThrow(await forumApi.meta(request)).viewer.user
		return redirect(viewer === null ? '/' : `/u/${viewer.handle}`)
	}
	return { error: null, done: intent, intent }
}

export default function Collection({ loaderData, actionData }: Route.ComponentProps) {
	const { t } = useLingui()
	const { collection, items, page, pageSize, total } = loaderData
	const openRef = useOpenThreadRef()
	const { detail } = useStageLinks()
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer.user ?? null
	const location = useLocation()
	const navigation = useNavigation()
	// The dialog stays open until a save succeeds: it remembers the answer it was opened over.
	const [editOpenedOver, setEditOpenedOver] = useState<typeof actionData | 'closed'>('closed')
	const [deleting, setDeleting] = useState(false)
	const done = actionData !== undefined && 'done' in actionData ? actionData.done : null
	const editing =
		editOpenedOver !== 'closed' && !(actionData !== editOpenedOver && done === 'update')
	const setEditing = (open: boolean) => setEditOpenedOver(open ? actionData : 'closed')
	const actionIntent =
		actionData !== undefined && 'intent' in actionData ? actionData.intent : undefined
	const error = actionData?.error ?? undefined
	const modalError = actionIntent === 'update' ? error : undefined
	const pageError = actionIntent !== 'update' ? error : undefined
	const busy = navigation.state !== 'idle'
	const base = `/collections/${collection.id}`
	const name = collection.name
	const count = collection.items
	const followers = collection.followers
	const owner = collection.owner
	const canFollow = viewer !== null && !collection.mine && collection.public

	return (
		<StageSplit label={t`收藏夹 ${name}`} short={name}>
			{(detailOpen) => (
				<>
					{detailOpen ? (
						<PaneBar className="gap-2!">
							<StageLink
								to={base}
								prefetch="intent"
								className="text-ink-strong hover:text-accent min-w-0 truncate text-heading font-bold"
							>
								{collection.name}
							</StageLink>
							<span className="ml-auto flex shrink-0 items-center">
								<FoldListButton />
							</span>
						</PaneBar>
					) : (
						<>
							<PaneBar>
								<Crumbs
									className="min-w-0 flex-1"
									items={
										owner !== null
											? [
													{ label: owner.displayName, to: `/u/${owner.handle}?tab=collections` },
													{ label: collection.name },
												]
											: [{ label: collection.name }]
									}
								/>
							</PaneBar>
							<PageHeader
								title={collection.name}
								bar={false}
								description={collection.description}
								meta={
									<>
										{!collection.public && (
											<Tag icon={Lock}>
												<Trans>私密</Trans>
											</Tag>
										)}
										{owner !== null && (
											<StageLink to={`/u/${owner.handle}`} className="hover:text-accent">
												{owner.displayName}
											</StageLink>
										)}
										<span className="tabular-nums">{t`${count} 个帖子`}</span>
										<span className="tabular-nums">{t`${followers} 人关注`}</span>
									</>
								}
								actions={
									collection.mine ? (
										<ActionMenu
											label={t`收藏夹操作`}
											size="md"
											items={[
												{
													id: 'edit',
													label: t`编辑`,
													icon: Pencil,
													onAction: () => setEditing(true),
												},
												{
													id: 'delete',
													label: t`删除`,
													icon: Trash2,
													danger: true,
													onAction: () => setDeleting(true),
												},
											]}
										/>
									) : canFollow ? (
										<Form method="post">
											<input type="hidden" name="intent" value="follow" />
											<input type="hidden" name="on" value={String(!collection.followed)} />
											<Button
												type="submit"
												size="sm"
												tone={collection.followed ? 'secondary' : 'primary'}
												aria-pressed={collection.followed}
												isPending={busy}
											>
												{collection.followed ? <UserCheck aria-hidden /> : <UserPlus aria-hidden />}
												{collection.followed ? t`已关注` : t({ message: '关注', context: 'verb' })}
											</Button>
										</Form>
									) : undefined
								}
							/>
							{!editing && <FormError message={pageError} />}
						</>
					)}
					{items.length === 0 ? (
						<EmptyState
							icon={Bookmark}
							title={total > 0 ? t`本页无内容` : t`暂无帖子`}
							hint={collection.mine && total === 0 ? t`可在帖子「⋯」菜单中收藏` : undefined}
							action={
								total > 0 ? (
									<ButtonLink
										to={buildPageHref(location.pathname, location.search, 1, LIST_PAGE_PARAM)}
										tone="secondary"
										size="sm"
									>
										<Trans>回到第一页</Trans>
									</ButtonLink>
								) : (
									<ButtonLink to="/" tone="secondary" size="sm">
										<Trans>返回首页</Trans>
									</ButtonLink>
								)
							}
						/>
					) : (
						<Panel
							as="ul"
							className="@container/threads divide-line divide-y max-lg:-mx-4 max-lg:rounded-none max-lg:border-x-0"
						>
							{items.map((thread) =>
								thread.kind === 'note' ? (
									<NoteCard
										key={thread.id}
										thread={thread}
										href={detail(thread.ref)}
										isActive={thread.ref === openRef || thread.id === openRef}
										category={thread.category}
										trailingAction={
											collection.mine ? <RemoveThreadButton threadId={thread.id} /> : undefined
										}
									/>
								) : (
									<ThreadRow
										key={thread.id}
										thread={thread}
										href={detail(thread.ref)}
										isActive={thread.ref === openRef || thread.id === openRef}
										category={thread.category}
										trailingAction={
											collection.mine ? <RemoveThreadButton threadId={thread.id} /> : undefined
										}
									/>
								),
							)}
						</Panel>
					)}
					<Pager page={page} pageSize={pageSize} total={total} paramName={LIST_PAGE_PARAM} />
					{collection.mine && (
						<>
							<EditDialog
								isOpen={editing}
								onOpenChange={setEditing}
								collection={collection}
								error={modalError}
								busy={busy}
							/>
							<ConfirmDialog
								isOpen={deleting}
								onOpenChange={setDeleting}
								title={t`删除收藏夹？`}
								body={t`仅删除收藏夹，不影响其中的帖子。`}
								confirmLabel={t`删除`}
								fields={{ intent: 'delete' }}
							/>
						</>
					)}
				</>
			)}
		</StageSplit>
	)
}

function RemoveThreadButton({ threadId }: { threadId: string }) {
	const { t } = useLingui()
	const fetcher = useFetcher<typeof action>()
	const busy = fetcher.state !== 'idle'
	const error = fetcher.state === 'idle' ? (fetcher.data?.error ?? undefined) : undefined
	return (
		<fetcher.Form method="post" className="inline-flex items-center gap-1">
			<input type="hidden" name="intent" value="remove" />
			<input type="hidden" name="threadId" value={threadId} />
			{error !== undefined && (
				<span role="alert" className="text-danger text-micro">
					{error}
				</span>
			)}
			<Button type="submit" tone="ghost" size="sm" isPending={busy} aria-label={t`从收藏夹移出`}>
				<X aria-hidden size={14} />
				<span className="max-sm:sr-only">
					<Trans>移出</Trans>
				</span>
			</Button>
		</fetcher.Form>
	)
}

function EditDialog({
	isOpen,
	onOpenChange,
	collection,
	error,
	busy,
}: {
	isOpen: boolean
	onOpenChange: (open: boolean) => void
	collection: Readonly<{ name: string; description: string; public: boolean }>
	error: string | undefined
	busy: boolean
}) {
	const { t } = useLingui()
	return (
		<Modal isOpen={isOpen} onOpenChange={onOpenChange}>
			<Modal.Backdrop isKeyboardDismissDisabled={false}>
				<Modal.Container size="md">
					<Modal.Dialog>
						<KeyboardScope>
							<Form method="post" className="flex flex-col gap-3">
								<input type="hidden" name="intent" value="update" />
								<Modal.Header>
									<Modal.Heading className="text-ink-strong text-heading font-bold">
										<Trans>编辑收藏夹</Trans>
									</Modal.Heading>
								</Modal.Header>
								<Modal.Body className="flex flex-col gap-3">
									<FormError message={error} />
									<TextInputField
										name="name"
										label={t`名称`}
										required
										maxLength={COLLECTION_NAME_MAX}
										defaultValue={collection.name}
										autoFocus
									/>
									<TextInputField
										name="description"
										label={t`简介`}
										maxLength={COLLECTION_DESCRIPTION_MAX}
										defaultValue={collection.description}
									/>
									<label className="flex cursor-pointer items-center gap-2.5">
										<input
											type="checkbox"
											name="public"
											className="accent-accent size-4"
											defaultChecked={collection.public}
										/>
										<span>
											<Trans>公开可见</Trans>
										</span>
									</label>
								</Modal.Body>
								<Modal.Footer className="flex justify-end gap-2">
									<Button tone="ghost" size="sm" onPress={() => onOpenChange(false)}>
										<Trans>取消</Trans>
									</Button>
									<Button tone="primary" size="sm" type="submit" isPending={busy}>
										<Trans>保存</Trans>
									</Button>
								</Modal.Footer>
							</Form>
						</KeyboardScope>
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	)
}
