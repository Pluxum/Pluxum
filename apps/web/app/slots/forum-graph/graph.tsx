import { GitFork, Network, Quote } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { Trans, useLingui } from '@lingui/react/macro'

import { StageLink } from '../../components/stage/stage'
import { Panel, SectionLabel } from '../../components/ui/display'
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
	const forkIds = new Set(
		data.edges.flatMap((e) => (e.kind === 'fork' ? [e.sourceId, e.targetId] : [])),
	)

	return (
		<section className="flex flex-col gap-2">
			<SectionLabel
				actions={
					<StageLink
						to={`/graph?center=${encodeURIComponent(thread.id)}`}
						className="text-accent text-meta hover:underline"
					>
						<Trans>查看图谱</Trans>
					</StageLink>
				}
			>
				<Trans>关联脉络</Trans>
			</SectionLabel>
			<Panel className="flex flex-col gap-2 p-3 text-meta">
				{neighbors.length === 0 ? (
					<div className="text-ink-weak flex items-center justify-between gap-2">
						<span>
							<Trans>暂无关联引用或分叉</Trans>
						</span>
						<StageLink to={`/graph`} className="text-ink-strong hover:underline">
							<Network aria-hidden size={13} className="inline" />
						</StageLink>
					</div>
				) : (
					<ul className="flex flex-col gap-1.5">
						{neighbors.slice(0, 6).map((node) => (
							<li key={node.id} className="flex items-center gap-1.5">
								{forkIds.has(node.id) ? (
									<GitFork aria-hidden size={12} className="text-accent shrink-0" />
								) : (
									<Quote aria-hidden size={12} className="text-ink-weak shrink-0" />
								)}
								<StageLink
									to={`/c/${node.categorySlug}/t/${node.ref}`}
									className="text-ink-strong min-w-0 truncate hover:underline"
									title={node.title}
								>
									{node.title || t`动态`}
								</StageLink>
							</li>
						))}
					</ul>
				)}
			</Panel>
		</section>
	)
}
