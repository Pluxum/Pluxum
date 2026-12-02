import { GitFork, Network, Quote, ZoomIn, ZoomOut } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'
import { t as tm } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'

import type { Route } from './+types/graph'
import { StageLink, useStageNavigate } from '../components/stage/stage'
import { Button } from '../components/ui/button'
import { PageHeader, Panel } from '../components/ui/display'
import { i18nOfRoot } from '../lib/i18n'
import { getForumJson } from '../lib/query'
import { pageTitle } from '../lib/site'
import { defineStage } from '../lib/stage'
import { parseGraph, type GraphEdge, type GraphNode } from '../slots/forum-graph/graph'

export const handle = defineStage({ layer: 'page', nav: true, wide: true })

export function meta({ matches }: Route.MetaArgs): Route.MetaDescriptors {
	const i18n = i18nOfRoot(matches[0].loaderData)
	return [{ title: pageTitle(matches[0].loaderData, tm(i18n)`帖子关系图谱`) }]
}

type PositionedNode = GraphNode & Readonly<{ x: number; y: number }>

function layoutNodes(nodes: readonly GraphNode[], centerId: string | null): PositionedNode[] {
	const cx = 420
	const cy = 260
	if (nodes.length === 0) return []
	if (centerId !== null) {
		const center = nodes.find((n) => n.id === centerId)
		const others = nodes.filter((n) => n.id !== centerId)
		const radius = Math.min(200, 110 + others.length * 10)
		const out: PositionedNode[] = center ? [{ ...center, x: cx, y: cy }] : []
		for (const [idx, node] of others.entries()) {
			const angle = (idx / Math.max(1, others.length)) * Math.PI * 2 - Math.PI / 2
			out.push({ ...node, x: cx + Math.cos(angle) * radius, y: cy + Math.sin(angle) * radius })
		}
		return out
	}
	const radius = Math.min(210, 90 + nodes.length * 12)
	return nodes.map((node, idx) => {
		const angle = (idx / Math.max(1, nodes.length)) * Math.PI * 2 - Math.PI / 2
		return { ...node, x: cx + Math.cos(angle) * radius, y: cy + Math.sin(angle) * radius }
	})
}

export default function GraphPage() {
	const { t } = useLingui()
	const [searchParams, setSearchParams] = useSearchParams()
	const navigate = useStageNavigate()
	const center = searchParams.get('center')
	const [kindFilter, setKindFilter] = useState<'all' | 'quote' | 'fork'>('all')
	const [zoom, setZoom] = useState(1)
	const [hovered, setHovered] = useState<PositionedNode | null>(null)

	const query = useQuery({
		queryKey: ['forum-graph', center ?? 'overview'],
		queryFn: async ({ signal }) => {
			const path = center
				? `/ext/forum-graph/neighborhood?threadId=${encodeURIComponent(center)}&depth=2`
				: `/ext/forum-graph/overview?limit=80`
			return parseGraph(await getForumJson(path, signal))
		},
	})

	const data = query.data
	const filteredEdges = useMemo<GraphEdge[]>(() => {
		if (!data) return []
		if (kindFilter === 'all') return data.edges
		return data.edges.filter((e) => e.kind === kindFilter)
	}, [data, kindFilter])

	const positioned = useMemo(() => layoutNodes(data?.nodes ?? [], data?.centerId ?? null), [data])
	const byId = useMemo(() => new Map(positioned.map((n) => [n.id, n])), [positioned])

	return (
		<div className="mx-auto max-w-[1100px]">
			<PageHeader
				title={t`帖子关系图谱`}
				meta={
					<span className="text-ink-weak flex items-center gap-1.5 text-meta">
						<Network aria-hidden size={13} />
						<Trans>聚合论坛内引用转发与分叉讨论连接</Trans>
					</span>
				}
				actions={
					<div className="flex flex-wrap items-center gap-1.5">
						{center !== null && (
							<Button size="sm" tone="ghost" onPress={() => setSearchParams({})}>
								<Trans>查看全局图谱</Trans>
							</Button>
						)}
						<Button
							size="sm"
							tone={kindFilter === 'all' ? 'primary' : 'ghost'}
							onPress={() => setKindFilter('all')}
						>
							<Trans>全部</Trans>
						</Button>
						<Button
							size="sm"
							tone={kindFilter === 'quote' ? 'primary' : 'ghost'}
							onPress={() => setKindFilter('quote')}
						>
							<Quote aria-hidden size={13} />
							<Trans>引用</Trans>
						</Button>
						<Button
							size="sm"
							tone={kindFilter === 'fork' ? 'primary' : 'ghost'}
							onPress={() => setKindFilter('fork')}
						>
							<GitFork aria-hidden size={13} />
							<Trans>分叉</Trans>
						</Button>
						<Button size="sm" tone="ghost" onPress={() => setZoom((z) => Math.max(0.6, z - 0.2))}>
							<ZoomOut aria-hidden size={14} />
						</Button>
						<Button size="sm" tone="ghost" onPress={() => setZoom((z) => Math.min(2, z + 0.2))}>
							<ZoomIn aria-hidden size={14} />
						</Button>
					</div>
				}
			/>

			<Panel className="relative mt-3 overflow-hidden p-3">
				{query.isLoading ? (
					<p className="text-ink-weak py-16 text-center text-ui">
						<Trans>正在构建图谱…</Trans>
					</p>
				) : positioned.length === 0 ? (
					<p className="text-ink-weak py-16 text-center text-ui">
						<Trans>暂无可展示的主题关联</Trans>
					</p>
				) : (
					<div className="relative">
						<svg
							viewBox="0 0 840 520"
							className="h-[520px] w-full select-none"
							role="img"
							aria-label={t`帖子关系图谱画布`}
						>
							<defs>
								<marker
									id="arrow-quote"
									viewBox="0 0 10 10"
									refX="22"
									refY="5"
									markerWidth="6"
									markerHeight="6"
									orient="auto-start-reverse"
								>
									<path d="M 0 1 L 10 5 L 0 9 z" fill="var(--c-text-weak)" />
								</marker>
								<marker
									id="arrow-fork"
									viewBox="0 0 10 10"
									refX="22"
									refY="5"
									markerWidth="6"
									markerHeight="6"
									orient="auto-start-reverse"
								>
									<path d="M 0 1 L 10 5 L 0 9 z" fill="var(--c-accent)" />
								</marker>
							</defs>
							<g transform={`translate(420 260) scale(${zoom}) translate(-420 -260)`}>
								{filteredEdges.map((edge) => {
									const src = byId.get(edge.sourceId)
									const dst = byId.get(edge.targetId)
									if (!src || !dst) return null
									const isFork = edge.kind === 'fork'
									return (
										<line
											key={`${edge.kind}:${edge.sourceId}:${edge.targetId}`}
											x1={src.x}
											y1={src.y}
											x2={dst.x}
											y2={dst.y}
											stroke={isFork ? 'var(--c-accent)' : 'var(--c-border)'}
											strokeWidth={isFork ? 2 : 1.5}
											strokeDasharray={isFork ? undefined : '4 3'}
											markerEnd={isFork ? 'url(#arrow-fork)' : 'url(#arrow-quote)'}
											opacity={0.85}
										/>
									)
								})}
								{positioned.map((node) => {
									const isCenter = node.id === data?.centerId
									const r = isCenter ? 14 : 10
									return (
										<g
											key={node.id}
											transform={`translate(${node.x}, ${node.y})`}
											className="cursor-pointer"
											onMouseEnter={() => setHovered(node)}
											onMouseLeave={() => setHovered((cur) => (cur?.id === node.id ? null : cur))}
											onClick={() => void navigate(`/c/${node.categorySlug}/t/${node.ref}`)}
										>
											<circle
												r={r}
												fill={isCenter ? 'var(--c-accent)' : 'var(--c-panel)'}
												stroke={isCenter ? 'var(--c-accent)' : 'var(--c-text-strong)'}
												strokeWidth={2}
											/>
											<text
												y={r + 14}
												textAnchor="middle"
												fontSize="11"
												fill="var(--c-text-strong)"
											>
												{node.title.slice(0, 14)}
												{node.title.length > 14 ? '…' : ''}
											</text>
										</g>
									)
								})}
							</g>
						</svg>

						{hovered !== null && (
							<div className="border-line bg-panel pointer-events-none absolute right-3 bottom-3 rounded-[2px] border px-3 py-2 text-meta shadow-sm">
								<p className="text-ink-strong font-bold">{hovered.title}</p>
								<p className="text-ink-weak">
									{hovered.categoryName} · {t`${hovered.replyCount} 回复`}
								</p>
							</div>
						)}
					</div>
				)}
				<div className="text-ink-weak border-line-soft mt-2 flex flex-wrap items-center justify-between gap-2 border-t pt-2 text-meta">
					<span>
						<Trans>实线：分叉新主题 · 虚线：引用/转发 · 点击节点直接跳转到主题</Trans>
					</span>
					<StageLink to="/" className="hover:text-ink-strong hover:underline">
						<Trans>返回首页</Trans>
					</StageLink>
				</div>
			</Panel>
		</div>
	)
}
