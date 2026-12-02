import { GitFork, Quote } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { Trans, useLingui } from '@lingui/react/macro'

import { StageLink } from '../../components/stage/stage'
import { getForumJson } from '../../lib/query'
import type { SlotProps } from '../slots'

const EXT_ID = 'forum-graph'

export type GraphNode = Readonly<{
	id: string
	ref: string
	title: string
	categorySlug: string
	categoryName: string
	replyCount: number
}>

export type GraphEdge = Readonly<{
	sourceId: string
	targetId: string
	kind: 'quote' | 'fork'
	weight: number
}>

export type GraphPayload = Readonly<{
	centerId: string | null
	nodes: GraphNode[]
	edges: GraphEdge[]
}>

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null
}

export function parseGraph(raw: unknown): GraphPayload | null {
	if (!record(raw) || !Array.isArray(raw.nodes) || !Array.isArray(raw.edges)) return null
	const nodes = raw.nodes.flatMap((n: unknown) =>
		record(n) &&
		typeof n.id === 'string' &&
		typeof n.ref === 'string' &&
		typeof n.title === 'string' &&
		typeof n.categorySlug === 'string' &&
		typeof n.categoryName === 'string' &&
		typeof n.replyCount === 'number'
			? [
					{
						id: n.id,
						ref: n.ref,
						title: n.title,
						categorySlug: n.categorySlug,
						categoryName: n.categoryName,
						replyCount: n.replyCount,
					},
				]
			: [],
	)
	const edges: GraphEdge[] = raw.edges.flatMap((e: unknown) =>
		record(e) &&
		typeof e.sourceId === 'string' &&
		typeof e.targetId === 'string' &&
		(e.kind === 'quote' || e.kind === 'fork') &&
		typeof e.weight === 'number'
			? [
					{
						sourceId: e.sourceId,
						targetId: e.targetId,
						kind: e.kind === 'fork' ? 'fork' : 'quote',
						weight: e.weight,
					},
				]
			: [],
	)
	return {
		centerId: typeof raw.centerId === 'string' ? raw.centerId : null,
		nodes,
		edges,
	}
}

/** `thread.sidebar`: compact 1-hop neighborhood links + deep link into `/graph`. */
export function GraphSidebar({ thread }: SlotProps['thread.sidebar']) {
	const { t } = useLingui()
	const query = useQuery({
		queryKey: [EXT_ID, 'neighborhood', thread.id],
		queryFn: async ({ signal }) =>
			parseGraph(
				await getForumJson(
					`/ext/${EXT_ID}/neighborhood?threadId=${encodeURIComponent(thread.id)}&depth=1`,
					signal,
				),
			),
	})

	const data = query.data
	if (!data) return null
	const neighbors = data.nodes.filter((n) => n.id !== thread.id)
	if (neighbors.length === 0) return null
	const forkIds = new Set(
		data.edges.flatMap((e) => (e.kind === 'fork' ? [e.sourceId, e.targetId] : [])),
	)

	return (
		<nav aria-label={t`关联脉络`} className="animate-notice-in flex flex-col gap-2">
			<div className="flex items-center justify-between gap-2">
				<p className="section-label">
					<Trans>关联脉络</Trans>
				</p>
				<StageLink
					to={`/graph?center=${encodeURIComponent(thread.id)}`}
					className="text-accent text-meta hover:underline"
				>
					<Trans>查看图谱</Trans>
				</StageLink>
			</div>
			<ul className="-mx-2 flex flex-col gap-1">
				{neighbors.slice(0, 6).map((node) => (
					<li key={node.id}>
						<StageLink
							to={`/c/${node.categorySlug}/t/${node.ref}`}
							className="hover:bg-hover flex items-center gap-1.5 rounded-[2px] px-2 py-1.5 text-meta leading-snug transition-colors"
							title={node.title}
						>
							{forkIds.has(node.id) ? (
								<GitFork aria-hidden size={12} className="text-accent shrink-0" />
							) : (
								<Quote aria-hidden size={12} className="text-ink-weak shrink-0" />
							)}
							<span className="text-ink-strong min-w-0 truncate">{node.title || t`动态`}</span>
						</StageLink>
					</li>
				))}
			</ul>
		</nav>
	)
}
