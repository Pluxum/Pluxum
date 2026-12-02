import { GitFork, Network, Quote, ZoomIn, ZoomOut } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import { t as tm } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'

import type { Route } from './+types/graph'
import { StageLink, useStageNavigate } from '../components/stage/stage'
import { Button, IconButton } from '../components/ui/button'
import { EmptyState, PageHeader, Panel } from '../components/ui/display'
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

function layoutRing(
	nodes: readonly GraphNode[],
	cx: number,
	cy: number,
	radius: number,
	angleOffset = 0,
): PositionedNode[] {
	return nodes.map((node, idx) => {
		const angle = (idx / Math.max(1, nodes.length)) * Math.PI * 2 - Math.PI / 2 + angleOffset
		return { ...node, x: cx + Math.cos(angle) * radius, y: cy + Math.sin(angle) * radius }
	})
}

function layoutNodes(nodes: readonly GraphNode[], centerId: string | null): PositionedNode[] {
	const cx = 420
	const cy = 260
	if (nodes.length === 0) return []
	if (centerId !== null) {
		const center = nodes.find((n) => n.id === centerId)
		const others = nodes.filter((n) => n.id !== centerId)
		const out: PositionedNode[] = center ? [{ ...center, x: cx, y: cy }] : []
		if (others.length <= 14) {
			const radius = Math.min(200, 110 + others.length * 6)
			return [...out, ...layoutRing(others, cx, cy, radius)]
		}
		const innerCount = Math.min(10, Math.floor(others.length / 3))
		const inner = others.slice(0, innerCount)
		const outer = others.slice(innerCount)
		return [
			...out,
			...layoutRing(inner, cx, cy, 120),
			...layoutRing(outer, cx, cy, 210, Math.PI / Math.max(1, outer.length)),
		]
	}
	if (nodes.length <= 16) {
		const radius = Math.min(205, 95 + nodes.length * 8)
		return layoutRing(nodes, cx, cy, radius)
	}
	if (nodes.length <= 36) {
		const innerCount = Math.min(12, Math.floor(nodes.length / 3))
		const inner = nodes.slice(0, innerCount)
		const outer = nodes.slice(innerCount)
		return [
			...layoutRing(inner, cx, cy, 118),
			...layoutRing(outer, cx, cy, 212, Math.PI / Math.max(1, outer.length)),
		]
	}
	const ring1 = nodes.slice(0, 10)
	const ring2 = nodes.slice(10, 32)
	const ring3 = nodes.slice(32)
	return [
		...layoutRing(ring1, cx, cy, 90),
		...layoutRing(ring2, cx, cy, 158, Math.PI / Math.max(1, ring2.length)),
		...layoutRing(ring3, cx, cy, 222, Math.PI / Math.max(1, ring3.length)),
	]
}

export default function GraphPage() {
	const { t } = useLingui()
	const [searchParams, setSearchParams] = useSearchParams()
	const navigate = useStageNavigate()
	const center = searchParams.get('center')
	const [kindFilter, setKindFilter] = useState<'all' | 'quote' | 'fork'>('all')
	const [zoom, setZoom] = useState(1)
	const [pan, setPan] = useState({ x: 0, y: 0 })
	const [isDragging, setIsDragging] = useState(false)
	const [animateTransform, setAnimateTransform] = useState(false)
	const [trackedCenter, setTrackedCenter] = useState(center)
	const [hovered, setHovered] = useState<PositionedNode | null>(null)
	const [svgEl, setSvgEl] = useState<SVGSVGElement | null>(null)
	const dragRef = useRef<{
		pointerId: number
		startX: number
		startY: number
		origX: number
		origY: number
		moved: boolean
	} | null>(null)
	const suppressClickRef = useRef(false)

	if (trackedCenter !== center) {
		setTrackedCenter(center)
		setAnimateTransform(false)
		setZoom(1)
		setPan({ x: 0, y: 0 })
		setHovered(null)
	}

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

	useEffect(() => {
		if (svgEl === null) return undefined
		const onWheel = (event: WheelEvent) => {
			event.preventDefault()
			setAnimateTransform(false)
			const factor = event.deltaY < 0 ? 1.12 : 0.89
			setZoom((cur) => Math.min(2.5, Math.max(0.5, Number((cur * factor).toFixed(2)))))
		}
		svgEl.addEventListener('wheel', onWheel, { passive: false })
		return () => svgEl.removeEventListener('wheel', onWheel)
	}, [svgEl])

	return (
		<div className="mx-auto max-w-[1100px]">
			<PageHeader
				title={t`帖子关系图谱`}
				description={t`聚合论坛内引用转发与分叉讨论连接`}
				actions={
					<div className="flex flex-wrap items-center gap-2">
						{center !== null && (
							<Button size="sm" tone="ghost" onPress={() => setSearchParams({})}>
								<Trans>查看全局图谱</Trans>
							</Button>
						)}
						<div
							role="group"
							aria-label={t`关系筛选`}
							className="border-line bg-panel inline-flex rounded-[2px] border p-0.5 text-meta"
						>
							<button
								type="button"
								aria-pressed={kindFilter === 'all'}
								onClick={() => setKindFilter('all')}
								className={`h-control-sm inline-flex cursor-pointer items-center rounded-[2px] px-2.5 transition-colors ${
									kindFilter === 'all'
										? 'bg-selected text-ink-strong font-bold'
										: 'text-ink-weak hover:bg-hover hover:text-ink-strong'
								}`}
							>
								<Trans>全部</Trans>
							</button>
							<button
								type="button"
								aria-pressed={kindFilter === 'quote'}
								onClick={() => setKindFilter('quote')}
								className={`h-control-sm inline-flex cursor-pointer items-center gap-1 rounded-[2px] px-2.5 transition-colors ${
									kindFilter === 'quote'
										? 'bg-selected text-ink-strong font-bold'
										: 'text-ink-weak hover:bg-hover hover:text-ink-strong'
								}`}
							>
								<Quote aria-hidden size={12} />
								<Trans>引用</Trans>
							</button>
							<button
								type="button"
								aria-pressed={kindFilter === 'fork'}
								onClick={() => setKindFilter('fork')}
								className={`h-control-sm inline-flex cursor-pointer items-center gap-1 rounded-[2px] px-2.5 transition-colors ${
									kindFilter === 'fork'
										? 'bg-selected text-ink-strong font-bold'
										: 'text-ink-weak hover:bg-hover hover:text-ink-strong'
								}`}
							>
								<GitFork aria-hidden size={12} />
								<Trans>分叉</Trans>
							</button>
						</div>
						<div className="flex items-center gap-0.5">
							<IconButton
								label={t`缩小`}
								size="sm"
								onPress={() => {
									setAnimateTransform(true)
									setZoom((z) => Math.max(0.5, Number((z - 0.2).toFixed(2))))
								}}
							>
								<ZoomOut aria-hidden />
							</IconButton>
							<button
								type="button"
								title={t`重置视图`}
								onClick={() => {
									setAnimateTransform(true)
									setZoom(1)
									setPan({ x: 0, y: 0 })
								}}
								className="text-ink-weak hover:bg-hover hover:text-ink-strong h-control-sm cursor-pointer rounded-[2px] px-1.5 text-meta tabular-nums transition-colors"
							>
								{Math.round(zoom * 100)}%
							</button>
							<IconButton
								label={t`放大`}
								size="sm"
								onPress={() => {
									setAnimateTransform(true)
									setZoom((z) => Math.min(2.5, Number((z + 0.2).toFixed(2))))
								}}
							>
								<ZoomIn aria-hidden />
							</IconButton>
						</div>
					</div>
				}
			/>

			{query.isLoading ? (
				<Panel className="mt-3 p-3">
					<p className="text-ink-weak py-16 text-center text-meta">
						<Trans>正在构建图谱…</Trans>
					</p>
				</Panel>
			) : positioned.length === 0 ? (
				<EmptyState
					icon={Network}
					title={t`暂无可展示的主题关联`}
					hint={t`帖子间产生引用转发或分叉讨论后，关联脉络会在此展示。`}
				/>
			) : (
				<Panel className="relative mt-3 overflow-hidden p-3">
					<div className="relative">
						<svg
							ref={setSvgEl}
							viewBox="0 0 840 520"
							className={`h-[min(65dvh,520px)] min-h-[320px] w-full touch-none select-none ${
								isDragging ? 'cursor-grabbing' : 'cursor-grab'
							}`}
							role="graphics-document"
							aria-label={t`帖子关系图谱画布`}
							onPointerDown={(e) => {
								if (e.button !== 0) return
								setAnimateTransform(false)
								e.currentTarget.setPointerCapture(e.pointerId)
								dragRef.current = {
									pointerId: e.pointerId,
									startX: e.clientX,
									startY: e.clientY,
									origX: pan.x,
									origY: pan.y,
									moved: false,
								}
							}}
							onPointerMove={(e) => {
								const d = dragRef.current
								if (!d || d.pointerId !== e.pointerId) return
								const dx = e.clientX - d.startX
								const dy = e.clientY - d.startY
								if (!d.moved && Math.hypot(dx, dy) > 4) {
									d.moved = true
									setIsDragging(true)
									setHovered(null)
								}
								if (d.moved) {
									const rect = e.currentTarget.getBoundingClientRect()
									const scaleX = rect.width > 0 ? 840 / rect.width : 1
									const scaleY = rect.height > 0 ? 520 / rect.height : 1
									setPan({ x: d.origX + dx * scaleX, y: d.origY + dy * scaleY })
								}
							}}
							onPointerUp={(e) => {
								const d = dragRef.current
								if (!d || d.pointerId !== e.pointerId) return
								if (d.moved) {
									suppressClickRef.current = true
									window.setTimeout(() => {
										suppressClickRef.current = false
									}, 0)
								}
								dragRef.current = null
								setIsDragging(false)
							}}
							onPointerCancel={() => {
								dragRef.current = null
								setIsDragging(false)
							}}
						>
							<defs>
								<marker
									id="arrow-quote"
									viewBox="0 0 10 10"
									markerUnits="userSpaceOnUse"
									refX="20"
									refY="5"
									markerWidth="9"
									markerHeight="9"
									orient="auto-start-reverse"
								>
									<path d="M 0 1 L 10 5 L 0 9 z" fill="var(--c-text-weak)" />
								</marker>
								<marker
									id="arrow-fork"
									viewBox="0 0 10 10"
									markerUnits="userSpaceOnUse"
									refX="20"
									refY="5"
									markerWidth="9"
									markerHeight="9"
									orient="auto-start-reverse"
								>
									<path d="M 0 1 L 10 5 L 0 9 z" fill="var(--c-accent)" />
								</marker>
							</defs>
							<g
								style={{
									transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
									transformOrigin: '420px 260px',
								}}
								className={
									animateTransform && !isDragging
										? 'transition-transform duration-200 ease-[var(--stage-ease)]'
										: undefined
								}
							>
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
											stroke={isFork ? 'var(--c-accent)' : 'var(--c-line)'}
											strokeWidth={isFork ? 2 : 1.5}
											strokeDasharray={isFork ? undefined : '4 3'}
											markerEnd={isFork ? 'url(#arrow-fork)' : 'url(#arrow-quote)'}
											opacity={0.85}
										/>
									)
								})}
								{positioned.map((node) => {
									const isCenter = node.id === data?.centerId
									const isHovered = hovered?.id === node.id
									const r = isCenter ? 14 : 10
									return (
										<g
											key={node.id}
											transform={`translate(${node.x}, ${node.y})`}
											role="link"
											tabIndex={0}
											aria-label={`${node.title} · ${node.categoryName} · ${t`${node.replyCount} 回复`}`}
											className="group/node cursor-pointer outline-none"
											onMouseEnter={() => {
												if (!isDragging) setHovered(node)
											}}
											onMouseLeave={() => setHovered((cur) => (cur?.id === node.id ? null : cur))}
											onFocus={() => setHovered(node)}
											onBlur={() => setHovered((cur) => (cur?.id === node.id ? null : cur))}
											onKeyDown={(e) => {
												if (e.key === 'Enter' || e.key === ' ') {
													e.preventDefault()
													void navigate(`/c/${node.categorySlug}/t/${node.ref}`)
												}
											}}
											onClick={() => {
												if (!suppressClickRef.current) {
													void navigate(`/c/${node.categorySlug}/t/${node.ref}`)
												}
											}}
										>
											<circle
												r={r}
												fill={isCenter ? 'var(--c-accent)' : 'var(--c-panel)'}
												stroke={isCenter || isHovered ? 'var(--c-accent)' : 'var(--c-text-strong)'}
												strokeWidth={isHovered ? 3 : 2}
												className="transition-[stroke-width,stroke] duration-150 group-focus-visible/node:stroke-[3px] group-focus-visible/node:stroke-[var(--c-accent)]"
											/>
											<text
												y={r + 15}
												textAnchor="middle"
												fontSize="13"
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
							<div className="border-line bg-panel shadow-overlay pointer-events-none absolute right-3 bottom-3 max-w-[calc(100%-1.5rem)] rounded-[2px] border px-3 py-2 text-meta">
								<p className="text-ink-strong truncate font-bold">{hovered.title}</p>
								<p className="text-ink-weak truncate">
									{hovered.categoryName} · {t`${hovered.replyCount} 回复`}
								</p>
							</div>
						)}
					</div>
					<div className="text-ink-weak border-line-soft mt-2 flex flex-wrap items-center justify-between gap-2 border-t pt-2 text-meta">
						<span>
							<Trans>实线：分叉新主题 · 虚线：引用/转发 · 拖拽平移画布，点击节点跳转</Trans>
						</span>
						<StageLink to="/" className="hover:text-ink-strong hover:underline">
							<Trans>返回首页</Trans>
						</StageLink>
					</div>
				</Panel>
			)}
		</div>
	)
}
