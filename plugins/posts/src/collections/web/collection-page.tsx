import { Bookmark, Lock, Pencil, Trash2, UserCheck, UserPlus, X } from 'lucide-react'
import { useState } from 'react'
import { useLocation, useRevalidator } from 'react-router'
import { Trans, useLingui } from '@lingui/react/macro'
import {
	defineWebPluginPage,
	FoldListButton,
	ThreadList,
	useOpenThreadRef,
	useThreadHref,
	useViewer,
	type WebPluginPageProps,
} from '@pluxum/sdk/web'
import {
	ActionMenu,
	Button,
	ButtonLink,
	buildPageHref,
	ConfirmDialog,
	Crumbs,
	DialogModal,
	EmptyState,
	FormError,
	LIST_PAGE_PARAM,
	PageHeader,
	PaneBar,
	Pager,
	postExtJson,
	StageLink,
	Tag,
	TextInputField,
	useStageNavigate,
} from '@pluxum/ui'

import {
	COLLECTION_DESCRIPTION_MAX,
	COLLECTION_NAME_MAX,
	COLLECTIONS_EXT_ID as EXT_ID,
	type CollectionPageDto,
} from './types.ts'

/** What a failed rename or follow says, and which of the two failed (the rename's shows in its dialog). */
type Failure = Readonly<{ intent: 'update' | 'follow'; message: string }>

function CollectionPage({ data, detailOpen }: WebPluginPageProps<CollectionPageDto>) {
	const { t, i18n } = useLingui()
	const { collection, items, page, pageSize, total } = data
	const openRef = useOpenThreadRef()
	const threadHref = useThreadHref()
	const viewer = useViewer()?.user ?? null
	const location = useLocation()
	const navigate = useStageNavigate()
	const revalidator = useRevalidator()
	const [editing, setEditing] = useState(false)
	const [deleting, setDeleting] = useState(false)
	const [busy, setBusy] = useState(false)
	const [failure, setFailure] = useState<Failure | null>(null)
	const modalError = failure?.intent === 'update' ? failure.message : undefined
	const pageError = failure !== null && failure.intent !== 'update' ? failure.message : undefined
	const base = `/collections/${collection.id}`
	const count = collection.items
	const followers = collection.followers
	const owner = collection.owner
	const canFollow = viewer !== null && !collection.mine && collection.public

	/** Renames or follows through the plugin, then reloads the page; the plugin decides who may. */
	async function run(intent: Failure['intent'], action: string, payload: Readonly<object>) {
		setBusy(true)
		setFailure(null)
		try {
			await postExtJson(EXT_ID, action, payload, { i18n })
			if (intent === 'update') setEditing(false)
			await revalidator.revalidate()
		} catch (caught) {
			const message =
				caught instanceof Error && caught.message !== '' ? caught.message : t`操作失败，请重试`
			setFailure({ intent, message })
		} finally {
			setBusy(false)
		}
	}

	async function deleteCollection() {
		await postExtJson(EXT_ID, 'delete', { id: collection.id }, { i18n })
		void navigate(viewer === null ? '/' : `/u/${viewer.handle}`)
	}

	return (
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
								<Button
									size="sm"
									tone={collection.followed ? 'secondary' : 'primary'}
									aria-pressed={collection.followed}
									isPending={busy}
									onPress={() =>
										void run('follow', 'follow', { id: collection.id, on: !collection.followed })
									}
								>
									{collection.followed ? <UserCheck aria-hidden /> : <UserPlus aria-hidden />}
									{collection.followed ? t`已关注` : t({ message: '关注', context: 'verb' })}
								</Button>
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
				<ThreadList
					items={items}
					hrefOf={(thread) => threadHref(thread.ref)}
					activeRef={openRef}
					categoryOf={(thread) => thread.category}
					showNoteCategory
					trailingActionOf={collection.mine ? removeThreadOf(collection.id) : undefined}
					className="@container/threads divide-line divide-y max-lg:-mx-4 max-lg:rounded-none max-lg:border-x-0"
				/>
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
						onSave={(input) => void run('update', 'update', { id: collection.id, ...input })}
					/>
					<ConfirmDialog
						isOpen={deleting}
						onOpenChange={setDeleting}
						title={t`删除收藏夹？`}
						body={t`仅删除收藏夹，不影响其中的帖子。`}
						confirmLabel={t`删除`}
						onConfirm={deleteCollection}
					/>
				</>
			)}
		</>
	)
}

/** The button at the end of a row that takes its thread out of the collection. */
function removeThreadOf(collectionId: string) {
	return (thread: Readonly<{ id: string }>) => (
		<RemoveThreadButton collectionId={collectionId} threadId={thread.id} />
	)
}

function RemoveThreadButton({
	collectionId,
	threadId,
}: {
	collectionId: string
	threadId: string
}) {
	const { t, i18n } = useLingui()
	const revalidator = useRevalidator()
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState<string | undefined>()

	async function remove() {
		setBusy(true)
		setError(undefined)
		try {
			await postExtJson(EXT_ID, 'save', { collectionId, threadId, on: false }, { i18n })
			await revalidator.revalidate()
		} catch (caught) {
			setError(
				caught instanceof Error && caught.message !== '' ? caught.message : t`操作失败，请重试`,
			)
		} finally {
			setBusy(false)
		}
	}

	return (
		<span className="inline-flex items-center gap-1">
			{error !== undefined && (
				<span role="alert" className="text-danger text-micro">
					{error}
				</span>
			)}
			<Button
				tone="ghost"
				size="sm"
				isPending={busy}
				aria-label={t`从收藏夹移出`}
				onPress={() => void remove()}
			>
				<X aria-hidden size={14} />
				<span className="max-sm:sr-only">
					<Trans>移出</Trans>
				</span>
			</Button>
		</span>
	)
}

function EditDialog({
	isOpen,
	onOpenChange,
	collection,
	error,
	busy,
	onSave,
}: {
	isOpen: boolean
	onOpenChange: (open: boolean) => void
	collection: Readonly<{ name: string; description: string; public: boolean }>
	error: string | undefined
	busy: boolean
	onSave: (input: Readonly<{ name: string; description: string; public: boolean }>) => void
}) {
	const { t } = useLingui()
	return (
		<DialogModal
			isOpen={isOpen}
			onOpenChange={(next) => {
				if (!next && busy) return
				onOpenChange(next)
			}}
			size="md"
			title={<Trans>编辑收藏夹</Trans>}
			onSubmit={(event) => {
				event.preventDefault()
				const form = new FormData(event.currentTarget)
				const text = (field: string) => {
					const value = form.get(field)
					return typeof value === 'string' ? value : ''
				}
				onSave({
					name: text('name'),
					description: text('description'),
					public: form.get('public') === 'on',
				})
			}}
			footer={
				<>
					<Button tone="ghost" size="sm" isDisabled={busy} onPress={() => onOpenChange(false)}>
						<Trans>取消</Trans>
					</Button>
					<Button tone="primary" size="sm" type="submit" isPending={busy}>
						<Trans>保存</Trans>
					</Button>
				</>
			}
		>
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
		</DialogModal>
	)
}

/**
 * A collection's page: 404 while Pluxum Collections is stopped, as for a private or unknown one.
 * Its owner renames, deletes it or takes threads out; others follow it. The plugin decides who may.
 */
export const collectionPage = defineWebPluginPage<CollectionPageDto>({
	path: '/collections/:collectionId',
	list: true,
	nav: true,
	async loader({ params, page, api }) {
		const query = new URLSearchParams({ id: params.collectionId ?? '' })
		if (page > 1) query.set('page', String(page))
		const result = api.orThrow(await api.call<CollectionPageDto>(`/ext/${EXT_ID}/get?${query}`))
		return {
			data: result,
			title: result.collection.name,
			description: result.collection.description,
		}
	},
	component: CollectionPage,
})
