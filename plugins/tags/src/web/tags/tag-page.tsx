import { tagPath } from '@pluxum/domain'
import { Hash } from 'lucide-react'
import { useLingui } from '@lingui/react/macro'
import {
	defineWebPluginPage,
	FoldListButton,
	ThreadList,
	useOpenThreadRef,
	useThreadHref,
	type WebPluginPageProps,
} from '@pluxum/sdk/web'
import {
	ButtonLink,
	EmptyState,
	LIST_PAGE_PARAM,
	PageHeader,
	PaneBar,
	Pager,
	StageLink,
} from '@pluxum/ui'

import { TAG_ORDERS, tagOrderOf, type TagOrder, type TagPageDto } from './types'

const EXT_ID = 'forum-tags'

/**
 * The host hands a page its path parameters as the URL spells them, so a Chinese topic arrives
 * percent-encoded. A topic's name never holds `%`, so decoding is safe even once the host does.
 */
function decoded(value: string): string {
	try {
		return decodeURIComponent(value)
	} catch {
		return value
	}
}

/** What the loader hands the page: the topic's page of threads, and the order it was read in. */
type TagPageData = TagPageDto & Readonly<{ order: TagOrder }>

function TagPage({ data, detailOpen }: WebPluginPageProps<TagPageData>) {
	const { t, i18n } = useLingui()
	const { tag, items, page, pageSize, total, order } = data
	const openRef = useOpenThreadRef()
	const threadHref = useThreadHref()
	const base = tagPath(tag.name)
	const count = tag.threads

	return (
		<>
			{detailOpen ? (
				<PaneBar className="gap-2!">
					<StageLink
						to={base}
						prefetch="intent"
						className="text-ink-strong hover:text-accent inline-flex min-w-0 items-center gap-1.5 text-heading font-bold"
					>
						<Hash aria-hidden size={15} className="text-accent shrink-0" />
						<span className="truncate">{tag.name}</span>
					</StageLink>
					<span className="ml-auto flex shrink-0 items-center">
						<FoldListButton />
					</span>
				</PaneBar>
			) : (
				<PageHeader
					title={
						<span className="inline-flex items-center gap-1.5">
							<Hash aria-hidden size={18} className="text-accent shrink-0" />
							<span>{tag.name}</span>
						</span>
					}
				/>
			)}
			<div className="mb-3 flex items-center justify-between gap-2">
				<nav aria-label={t`排序`} className="flex items-center gap-1 text-meta">
					{TAG_ORDERS.map((option) => (
						<StageLink
							key={option.id}
							to={option.id === 'new' ? `${base}?order=new` : base}
							aria-current={option.id === order ? 'page' : undefined}
							className={`rounded-[2px] px-2 py-1 transition-colors ${
								option.id === order
									? 'bg-control text-ink-strong font-bold'
									: 'text-ink-weak hover:text-ink-strong'
							}`}
						>
							{i18n._(option.label)}
						</StageLink>
					))}
				</nav>
				<span className="text-ink-weak shrink-0 text-meta tabular-nums">{t`${count} 帖`}</span>
			</div>
			{items.length === 0 ? (
				<EmptyState
					icon={Hash}
					title={total > 0 ? t`本页无内容` : t`该话题下暂无帖子`}
					action={
						<ButtonLink to={total > 0 ? base : '/'} tone="secondary" size="sm">
							{total > 0 ? t`回到第一页` : t`返回首页`}
						</ButtonLink>
					}
				/>
			) : (
				<ThreadList
					items={items}
					hrefOf={(thread) => threadHref(thread.ref)}
					activeRef={openRef}
					categoryOf={(thread) => thread.category}
					showNoteCategory
					time={order === 'new' ? 'created' : 'last'}
					className="@container/threads divide-line divide-y max-lg:-mx-4 max-lg:rounded-none max-lg:border-x-0"
				/>
			)}
			<Pager page={page} pageSize={pageSize} total={total} paramName={LIST_PAGE_PARAM} />
		</>
	)
}

/**
 * A topic's page. `?order=new` lists the newest threads first; threads opened beside keep it
 * (`carry`). 404 while Pluxum Tags is stopped, as for a topic nobody has used.
 */
export const tagPage = defineWebPluginPage<TagPageData>({
	path: '/tags/:name',
	list: true,
	nav: true,
	carry: ['order'],
	async loader({ url, params, page, api }) {
		const order = tagOrderOf(url)
		const query = new URLSearchParams({ name: decoded(params.name ?? '') })
		if (order !== 'active') query.set('order', order)
		if (page > 1) query.set('page', String(page))
		const result = api.orThrow(await api.call<TagPageDto>(`/ext/${EXT_ID}/threads?${query}`))
		return { data: { ...result, order }, title: `#${result.tag.name}#` }
	},
	component: TagPage,
})
