import { Modal } from '@heroui/react'
import { Bookmark, Lock, Plus } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useState } from 'react'
import { useRevalidator, useRouteLoaderData } from 'react-router'
import type { I18n } from '@lingui/core'
import { t as tm } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'

import { StageLink } from '../../components/stage/stage'
import { Button } from '../../components/ui/button'
import { EmptyState, FormError, MetaItem, MetaList, Panel } from '../../components/ui/display'
import { KeyboardScope } from '../../components/ui/keyboard-scope'
import { apiErrorTextOfBody } from '../../lib/api-errors'
import {
	COLLECTION_NAME_MAX,
	COLLECTIONS_EXT_ID as EXT_ID,
	collectionSummariesOf,
	ownCollectionsOf,
} from '../../lib/collections'
import { getForumJson } from '../../lib/query'
import { useThreadContext } from '../../lib/thread-context'
import type { loader as rootLoader } from '../../root'
import type { SlotProps } from '../slots'

/** Posts to one of the plugin's write actions from the browser; throws the error's text. */
async function postExt(i18n: I18n, action: string, input: unknown): Promise<unknown> {
	let response: Response
	try {
		response = await fetch(`/api/forum/ext/${EXT_ID}/${action}`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', accept: 'application/json' },
			body: JSON.stringify(input),
		})
	} catch {
		throw new Error(tm(i18n)`网络错误，请重试`)
	}
	const body: unknown = await response.json().catch(() => null)
	if (!response.ok) {
		throw new Error(apiErrorTextOfBody(i18n, body) ?? tm(i18n)`操作失败，请重试`)
	}
	return body
}

/**
 * `post.actions`: 「收藏到…」 in the opening post's menu, for signed-in members. It opens a list
 * of their collections, each with a box to put the thread in or take it out, and a way to make a
 * new one that holds it straight away.
 */
export function SaveAction({ post, setMenuItems }: SlotProps['post.actions']) {
	const { t } = useLingui()
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer.user ?? null
	const context = useThreadContext()
	const [open, setOpen] = useState(false)
	const available = context !== null && viewer !== null && post.number === 1 && !post.deleted
	const openDialog = useCallback(() => setOpen(true), [])

	useEffect(() => {
		setMenuItems(available ? [{ id: 'collect', label: t`收藏到…`, onAction: openDialog }] : [])
	}, [available, openDialog, setMenuItems, t])

	if (!available) return null
	return (
		<Modal isOpen={open} onOpenChange={setOpen}>
			<Modal.Backdrop isKeyboardDismissDisabled={false}>
				<Modal.Container size="sm">
					<Modal.Dialog>
						<KeyboardScope>
							<Modal.Header>
								<Modal.Heading className="text-ink-strong text-heading font-bold">
									<Trans>收藏到…</Trans>
								</Modal.Heading>
							</Modal.Header>
							{open && <SaveList threadId={context.thread.id} />}
							<Modal.Footer className="flex justify-end">
								<Button tone="ghost" size="sm" onPress={() => setOpen(false)}>
									<Trans>完成</Trans>
								</Button>
							</Modal.Footer>
						</KeyboardScope>
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	)
}

function SaveList({ threadId }: { threadId: string }) {
	const { t, i18n } = useLingui()
	const queryClient = useQueryClient()
	const revalidator = useRevalidator()
	const key = [EXT_ID, 'mine', threadId]
	const mine = useQuery({
		queryKey: key,
		queryFn: async ({ signal }) =>
			ownCollectionsOf(
				await getForumJson(`/ext/${EXT_ID}/mine?threadId=${encodeURIComponent(threadId)}`, signal),
			),
	})
	const refresh = () => {
		void queryClient.invalidateQueries({ queryKey: [EXT_ID] })
		void revalidator.revalidate()
	}
	const [pendingIds, setPendingIds] = useState<ReadonlyMap<string, boolean>>(() => new Map())
	const save = useMutation({
		mutationFn: (input: Readonly<{ collectionId: string; on: boolean }>) =>
			postExt(i18n, 'save', { ...input, threadId }),
		onMutate: (input) => {
			setPendingIds((prev) => new Map(prev).set(input.collectionId, input.on))
		},
		onSettled: (_data, _err, input) => {
			setPendingIds((prev) => {
				const next = new Map(prev)
				next.delete(input.collectionId)
				return next
			})
			refresh()
		},
	})
	const create = useMutation({
		mutationFn: (input: Readonly<{ name: string; public: boolean }>) =>
			postExt(i18n, 'create', { ...input, threadId }),
		onSuccess: refresh,
	})
	const [name, setName] = useState('')
	const [shared, setShared] = useState(false)
	const error = save.error?.message ?? create.error?.message

	return (
		<Modal.Body className="flex flex-col gap-3">
			<FormError message={error} />
			{mine.data === undefined ? (
				<p className="text-ink-weak text-meta">{mine.isError ? t`加载失败` : t`加载中…`}</p>
			) : mine.data.length === 0 ? (
				<p className="text-ink-weak text-meta">
					<Trans>暂无收藏夹，可在下方新建</Trans>
				</p>
			) : (
				<ul className="flex max-h-72 flex-col overflow-y-auto">
					{mine.data.map((collection) => {
						const pendingOn = pendingIds.get(collection.id)
						const checked = pendingOn !== undefined ? pendingOn : collection.contains
						const threads = collection.items
						return (
							<li key={collection.id}>
								<label className="hover:bg-hover flex cursor-pointer items-center gap-2.5 rounded-[2px] px-2 py-2">
									<input
										type="checkbox"
										className="accent-accent size-4"
										checked={checked}
										disabled={pendingIds.has(collection.id)}
										onChange={(event) =>
											save.mutate({ collectionId: collection.id, on: event.currentTarget.checked })
										}
									/>
									<span className="text-ink min-w-0 flex-1 truncate">{collection.name}</span>
									{!collection.public && (
										<Lock aria-label={t`私密`} size={12} className="text-ink-weak shrink-0" />
									)}
									<span className="text-ink-weak shrink-0 text-meta tabular-nums">
										{t`${threads} 帖`}
									</span>
								</label>
							</li>
						)
					})}
				</ul>
			)}
			<form
				className="border-line flex flex-col gap-2 border-t pt-3"
				onSubmit={(event) => {
					event.preventDefault()
					if (name.trim() === '') return
					create.mutate(
						{ name, public: shared },
						{
							onSuccess: () => {
								setName('')
								setShared(false)
							},
						},
					)
				}}
			>
				<div className="flex gap-2">
					<input
						aria-label={t`新收藏夹的名称`}
						placeholder={t`新收藏夹`}
						maxLength={COLLECTION_NAME_MAX}
						value={name}
						onChange={(event) => setName(event.currentTarget.value)}
						className="input min-w-0 flex-1"
					/>
					<Button
						type="submit"
						tone="secondary"
						isPending={create.isPending}
						isDisabled={name.trim() === ''}
					>
						<Plus aria-hidden />
						<Trans>新建并收藏</Trans>
					</Button>
				</div>
				<label className="text-ink-weak flex cursor-pointer items-center gap-2 text-meta">
					<input
						type="checkbox"
						className="accent-accent size-4"
						checked={shared}
						onChange={(event) => setShared(event.currentTarget.checked)}
					/>
					<Trans>公开可见</Trans>
				</label>
			</form>
		</Modal.Body>
	)
}

/**
 * A member's collections on their profile tab, the public ones (and the private ones for the
 * member themselves).
 */
export function ProfileCollections({ profile }: SlotProps['user.profile.tabs']) {
	const { t } = useLingui()
	const userId = profile.user.id
	const loaded = useQuery({
		queryKey: [EXT_ID, 'of-user', userId],
		queryFn: async ({ signal }) =>
			collectionSummariesOf(
				await getForumJson(`/ext/${EXT_ID}/of-user?user=${encodeURIComponent(userId)}`, signal),
			),
	})
	if (loaded.isPending) {
		return <p className="text-ink-weak px-1 py-4 text-meta">{t`加载中…`}</p>
	}
	if (loaded.isError) {
		return (
			<div className="flex flex-col items-start gap-2 px-1 py-4">
				<p className="text-danger text-meta">
					<Trans>收藏夹加载失败，请重试。</Trans>
				</p>
				<Button tone="secondary" size="sm" onPress={() => void loaded.refetch()}>
					<Trans>重试</Trans>
				</Button>
			</div>
		)
	}
	const items = loaded.data ?? []
	if (items.length === 0) {
		return <EmptyState icon={Bookmark} title={t`暂无收藏夹`} />
	}
	return (
		<Panel as="ul" className="divide-line grid divide-y">
			{items.map((collection) => {
				const threads = collection.items
				const followers = collection.followers
				return (
					<li key={collection.id}>
						<StageLink
							to={`/collections/${collection.id}`}
							prefetch="intent"
							className="hover:bg-hover flex flex-col gap-1 px-4 py-3 transition-colors sm:flex-row sm:items-center sm:gap-3"
						>
							<span className="flex min-w-0 flex-1 items-center gap-3">
								<Bookmark aria-hidden size={16} className="text-ink-weak shrink-0" />
								<span className="min-w-0 flex-1">
									<span className="text-ink-strong flex items-center gap-1.5 font-bold">
										<span className="truncate">{collection.name}</span>
										{!collection.public && (
											<Lock aria-label={t`私密`} size={12} className="text-ink-weak shrink-0" />
										)}
									</span>
									{collection.description !== '' && (
										<span className="text-ink-weak block truncate text-meta">
											{collection.description}
										</span>
									)}
								</span>
							</span>
							<MetaList as="span" className="shrink-0 pl-7 text-meta sm:pl-0">
								<MetaItem tone="tertiary">{t`${threads} 帖`}</MetaItem>
								<MetaItem tone="tertiary">{t`${followers} 人关注`}</MetaItem>
							</MetaList>
						</StageLink>
					</li>
				)
			})}
		</Panel>
	)
}
