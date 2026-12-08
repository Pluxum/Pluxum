import { ArrowUpRight, Focus, GitFork, Network, Quote, X, ZoomIn, ZoomOut } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import { t as tm } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'

import type { Route } from './+types/graph'
import { StageLink, useStageNavigate } from '../components/stage/stage'
import { Button, ButtonLink, IconButton } from '../components/ui/button'
import { EmptyState, MetaItem, MetaList, PageHeader, Panel } from '../components/ui/display'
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

type PositionedNode = GraphNode & Readonly<{ x: number; y: number; degree: number }>

function layoutNodes(
	nodes: readonly GraphNode[],
	edges: readonly GraphEdge[],
	centerId: string | null,
): PositionedNode[] {
	const cx = 420
	const cy = 260
	if (nodes.length === 0) return []
	const degreeMap = new Map<string, number>()
	for (const node of nodes) degreeMap.set(node.id, 0)
	for (const edge of edges) {
		if (degreeMap.has(edge.sourceId))
			degreeMap.set(edge.sourceId, (degreeMap.get(edge.sourceId) ?? 0) + 1)
		if (degreeMap.has(edge.targetId))
			degreeMap.set(edge.targetId, (degreeMap.get(edge.targetId) ?? 0) + 1)
	}

	const others = nodes
		.filter((n) => n.id !== centerId)
		.toSorted(
			(a, b) => (degreeMap.get(b.id) ?? 0) - (degreeMap.get(a.id) ?? 0) || a.id.localeCompare(b.id),
		)

	const pos = new Map<string, { x: number; y: number }>()
	if (centerId !== null && nodes.some((n) => n.id === centerId)) {
		pos.set(centerId, { x: cx, y: cy })
	}
	const ringCount = Math.max(1, others.length)
	for (let i = 0; i < others.length; i += 1) {
		const ring = i < 12 ? 0 : i < 36 ? 1 : 2
		const radius = ring === 0 ? 115 : ring === 1 ? 190 : 240
		const angle = (i / ringCount) * Math.PI * 2 - Math.PI / 2 + ring * 0.45
		pos.set(others[i].id, {
			x: cx + Math.cos(angle) * radius,
			y: cy + Math.sin(angle) * radius * 0.85,
		})
	}

	// Deterministic collision-relaxation + spring pass so labels & nodes stay legible.
	const ids = nodes.map((n) => n.id)
	const minDist = nodes.length > 40 ? 48 : 64
	const disp = new Map<string, { dx: number; dy: number }>()
	for (let iter = 0; iter < 50; iter += 1) {
		for (const id of ids) disp.set(id, { dx: 0, dy: 0 })
		for (let i = 0; i < ids.length; i += 1) {
			const idA = ids[i]
			const pA = pos.get(idA)
			if (!pA) continue
			for (let j = i + 1; j < ids.length; j += 1) {
				const idB = ids[j]
				const pB = pos.get(idB)
				if (!pB) continue
				let vx = pA.x - pB.x
				let vy = pA.y - pB.y
				let dist = Math.hypot(vx, vy)
				if (dist < 0.01) {
					vx = 1
					vy = 0.5
					dist = Math.hypot(vx, vy)
				}
				const repulse =
					dist < minDist ? (minDist - dist) * 0.48 + 300 / (dist * dist) : 220 / (dist * dist)
				const fx = (vx / dist) * repulse
				const fy = (vy / dist) * repulse
				const dA = disp.get(idA)
				const dB = disp.get(idB)
				if (dA && idA !== centerId) {
					dA.dx += fx
					dA.dy += fy
				}
				if (dB && idB !== centerId) {
					dB.dx -= fx
					dB.dy -= fy
				}
			}
		}
		for (const edge of edges) {
			const pA = pos.get(edge.sourceId)
			const pB = pos.get(edge.targetId)
			if (!pA || !pB) continue
			const vx = pB.x - pA.x
			const vy = pB.y - pA.y
			const dist = Math.max(1, Math.hypot(vx, vy))
			const ideal = 110
			const pull = (dist - ideal) * 0.06
			const fx = (vx / dist) * pull
			const fy = (vy / dist) * pull
			const dA = disp.get(edge.sourceId)
			const dB = disp.get(edge.targetId)
			if (dA && edge.sourceId !== centerId) {
				dA.dx += fx
				dA.dy += fy
			}
			if (dB && edge.targetId !== centerId) {
				dB.dx -= fx
				dB.dy -= fy
			}
		}
		for (const id of ids) {
			if (id === centerId) continue
			const p = pos.get(id)
			const d = disp.get(id)
			if (!p || !d) continue
			// Gentle centering pull to keep components inside the viewBox.
			const gx = (cx - p.x) * 0.025
			const gy = (cy - p.y) * 0.025
			const stepX = Math.max(-18, Math.min(18, d.dx + gx))
			const stepY = Math.max(-18, Math.min(18, d.dy + gy))
			p.x = Math.max(54, Math.min(786, p.x + stepX))
			p.y = Math.max(40, Math.min(468, p.y + stepY))
		}
	}

	return nodes.map((node) => {
		const p = pos.get(node.id) ?? { x: cx, y: cy }
		return { ...node, x: p.x, y: p.y, degree: degreeMap.get(node.id) ?? 0 }
	})
}

type KindFilter = 'all' | 'quote' | 'fork'

export default function GraphPage() {
	const { t } = useLingui()
	const [searchParams, setSearchParams] = useSearchParams()
	const navigate = useStageNavigate()
	const center = searchParams.get('center')
	const kindParam = searchParams.get('kind')
	const kindFilter: KindFilter = kindParam === 'quote' || kindParam === 'fork' ? kindParam : 'all'
	const [view, setView] = useState({ zoom: 1, pan: { x: 0, y: 0 } })
	const [isDragging, setIsDragging] = useState(false)
	const [animateTransform, setAnimateTransform] = useState(false)
	const [trackedCenter, setTrackedCenter] = useState(center)
	const [hovered, setHovered] = useState<PositionedNode | null>(null)
	const [selectedId, setSelectedId] = useState<string | null>(null)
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
		setView({ zoom: 1, pan: { x: 0, y: 0 } })
		setHovered(null)
		setSelectedId(null)
	}

	const setKindFilter = (nextKind: KindFilter) => {
		setSearchParams((prev) => {
			const next = new URLSearchParams(prev)
			if (nextKind === 'all') next.delete('kind')
			else next.set('kind', nextKind)
			return next
		})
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

	const visibleNodes = useMemo<GraphNode[]>(() => {
		if (!data) return []
		if (kindFilter === 'all') return data.nodes
		const incident = new Set<string>()
		for (const edge of filteredEdges) {
			incident.add(edge.sourceId)
			incident.add(edge.targetId)
		}
		if (data.centerId !== null) incident.add(data.centerId)
		return data.nodes.filter((n) => incident.has(n.id))
	}, [data, kindFilter, filteredEdges])

	const positioned = useMemo(
		() => layoutNodes(visibleNodes, filteredEdges, data?.centerId ?? null),
		[visibleNodes, filteredEdges, data?.centerId],
	)
	const byId = useMemo(() => new Map(positioned.map((n) => [n.id, n])), [positioned])
	const selectedNode = selectedId !== null ? (byId.get(selectedId) ?? null) : null
	const activeCard = hovered ?? selectedNode
	const labelDegreeThreshold = useMemo(() => {
		if (positioned.length <= 18) return 0
		const sorted = positioned.map((n) => n.degree).toSorted((a, b) => b - a)
		return sorted[Math.min(14, sorted.length - 1)] ?? 1
	}, [positioned])

	useEffect(() => {
		if (svgEl === null) return undefined
		const onWheel = (event: WheelEvent) => {
			event.preventDefault()
			setAnimateTransform(false)
			const rect = svgEl.getBoundingClientRect()
			const svgScale =
				rect.width > 0 && rect.height > 0 ? Math.min(rect.width / 840, rect.height / 520) : 1
			const ox = rect.left + (rect.width - 840 * svgScale) / 2
			const oy = rect.top + (rect.height - 520 * svgScale) / 2
			const vx = svgScale > 0 ? (event.clientX - ox) / svgScale : 420
			const vy = svgScale > 0 ? (event.clientY - oy) / svgScale : 260
			const dx = vx - 420
			const dy = vy - 260
			const factor = event.deltaY < 0 ? 1.12 : 0.89
			setView((cur) => {
				const nextZoom = Math.min(2.5, Math.max(0.5, Number((cur.zoom * factor).toFixed(2))))
				const ratio = nextZoom / cur.zoom
				return {
					zoom: nextZoom,
					pan: {
						x: dx - ratio * (dx - cur.pan.x),
						y: dy - ratio * (dy - cur.pan.y),
					},
				}
			})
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
							<Button
								size="sm"
								tone="ghost"
								onPress={() =>
									setSearchParams((prev) => {
										const next = new URLSearchParams(prev)
										next.delete('center')
										return next
									})
								}
							>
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
									setView((cur) => ({
										...cur,
										zoom: Math.max(0.5, Number((cur.zoom - 0.2).toFixed(2))),
									}))
								}}
							>
								<ZoomOut aria-hidden />
							</IconButton>
							<button
								type="button"
								title={t`重置视图`}
								onClick={() => {
									setAnimateTransform(true)
									setView({ zoom: 1, pan: { x: 0, y: 0 } })
								}}
								className="text-ink-weak hover:bg-hover hover:text-ink-strong h-control-sm cursor-pointer rounded-[2px] px-1.5 text-meta tabular-nums transition-colors"
							>
								{Math.round(view.zoom * 100)}%
							</button>
							<IconButton
								label={t`放大`}
								size="sm"
								onPress={() => {
									setAnimateTransform(true)
									setView((cur) => ({
										...cur,
										zoom: Math.min(2.5, Number((cur.zoom + 0.2).toFixed(2))),
									}))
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
			) : query.isError ? (
				<Panel className="mt-3 flex flex-col items-center justify-center gap-3 px-4 py-14 text-center">
					<p className="text-danger text-meta">
						<Trans>图谱加载失败，请稍后重试。</Trans>
					</p>
					<Button tone="secondary" size="sm" onPress={() => void query.refetch()}>
						<Trans>重试</Trans>
					</Button>
				</Panel>
			) : positioned.length === 0 ? (
				<EmptyState
					icon={Network}
					title={t`暂无可展示的主题关联`}
					hint={t`帖子间产生引用转发或分叉讨论后，关联脉络会在此展示。`}
					action={
						<ButtonLink to="/" tone="secondary" size="sm">
							<Trans>返回首页</Trans>
						</ButtonLink>
					}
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
								dragRef.current = {
									pointerId: e.pointerId,
									startX: e.clientX,
									startY: e.clientY,
									origX: view.pan.x,
									origY: view.pan.y,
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
									e.currentTarget.setPointerCapture(e.pointerId)
									setIsDragging(true)
									setHovered(null)
								}
								if (d.moved) {
									const rect = e.currentTarget.getBoundingClientRect()
									const scale =
										rect.width > 0 && rect.height > 0
											? Math.max(840 / rect.width, 520 / rect.height)
											: 1
									setView((cur) => ({
										...cur,
										pan: { x: d.origX + dx * scale, y: d.origY + dy * scale },
									}))
								}
							}}
							onPointerUp={(e) => {
								const d = dragRef.current
								if (!d || d.pointerId !== e.pointerId) return
								if (d.moved) {
									if (e.currentTarget.hasPointerCapture(e.pointerId)) {
										e.currentTarget.releasePointerCapture(e.pointerId)
									}
									suppressClickRef.current = true
									window.setTimeout(() => {
										suppressClickRef.current = false
									}, 0)
								} else if (e.target === e.currentTarget) {
									setSelectedId(null)
								}
								dragRef.current = null
								setIsDragging(false)
							}}
							onPointerCancel={(e) => {
								const d = dragRef.current
								if (d && e.currentTarget.hasPointerCapture(d.pointerId)) {
									e.currentTarget.releasePointerCapture(d.pointerId)
								}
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
									transform: `translate(${view.pan.x}px, ${view.pan.y}px) scale(${view.zoom})`,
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
									const isSelected = selectedId === node.id
									const r = isCenter ? 14 : 10
									const replies = node.replyCount
									const showLabel =
										isCenter ||
										isHovered ||
										isSelected ||
										view.zoom >= 1.35 ||
										node.degree >= labelDegreeThreshold
									return (
										<g
											key={node.id}
											transform={`translate(${node.x}, ${node.y})`}
											role="button"
											tabIndex={0}
											aria-pressed={isSelected}
											aria-label={`${node.title}，${node.categoryName}，${t`${replies} 回复`}`}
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
													if (isSelected) {
														void navigate(`/c/${node.categorySlug}/t/${node.ref}`)
													} else {
														setSelectedId(node.id)
													}
												}
											}}
											onClick={(e) => {
												e.stopPropagation()
												if (suppressClickRef.current) return
												setSelectedId(node.id)
											}}
										>
											<circle
												r={r}
												fill={isCenter ? 'var(--c-accent)' : 'var(--c-panel)'}
												stroke={
													isCenter || isHovered || isSelected
														? 'var(--c-accent)'
														: 'var(--c-text-strong)'
												}
												strokeWidth={isHovered || isSelected ? 3 : 2}
												className="transition-[stroke-width,stroke] duration-150 group-focus-visible/node:stroke-[3px] group-focus-visible/node:stroke-[var(--c-accent)]"
											/>
											{showLabel && (
												<text
													y={r + 15}
													textAnchor="middle"
													fontSize="12"
													fill="var(--c-text-strong)"
												>
													{node.title.slice(0, 14)}
													{node.title.length > 14 ? '…' : ''}
												</text>
											)}
										</g>
									)
								})}
							</g>
						</svg>

						{activeCard !== null && (
							<NodeInspector
								card={activeCard}
								selected={selectedNode}
								onClear={() => setSelectedId(null)}
								onFocusCenter={(id) =>
									setSearchParams((prev) => {
										const next = new URLSearchParams(prev)
										next.set('center', id)
										return next
									})
								}
								onOpen={(path) => void navigate(path)}
							/>
						)}
					</div>
					<div className="text-ink-weak border-line-soft mt-2 flex flex-wrap items-center justify-between gap-2 border-t pt-2 text-meta">
						<MetaList className="flex-wrap gap-y-1">
							<MetaItem>
								<Trans>实线：分叉新主题</Trans>
							</MetaItem>
							<MetaItem>
								<Trans>虚线：引用/转发</Trans>
							</MetaItem>
							<MetaItem tone="tertiary">
								<Trans>拖拽平移，点击节点查看详情</Trans>
							</MetaItem>
						</MetaList>
						<StageLink to="/" className="hover:text-ink-strong hover:underline">
							<Trans>返回首页</Trans>
						</StageLink>
					</div>
				</Panel>
			)}
		</div>
	)
}

function NodeInspector({
	card,
	selected,
	onClear,
	onFocusCenter,
	onOpen,
}: {
	card: PositionedNode
	selected: PositionedNode | null
	onClear: () => void
	onFocusCenter: (id: string) => void
	onOpen: (path: string) => void
}) {
	const { t } = useLingui()
	const replies = card.replyCount
	return (
		<div className="border-line bg-panel shadow-overlay absolute right-3 bottom-3 max-w-[min(320px,calc(100%-1.5rem))] rounded-[2px] border px-3 py-2 text-meta">
			<div className="flex items-start gap-2">
				<div className="min-w-0 flex-1">
					<p className="text-ink-strong truncate font-bold">{card.title}</p>
					<MetaList>
						<MetaItem className="min-w-0 truncate">{card.categoryName}</MetaItem>
						<MetaItem tone="tertiary" className="shrink-0">
							{t`${replies} 回复`}
						</MetaItem>
					</MetaList>
				</div>
				{selected !== null && (
					<IconButton size="sm" label={t`取消选中`} onPress={onClear}>
						<X aria-hidden />
					</IconButton>
				)}
			</div>
			{selected !== null && (
				<div className="border-line-soft mt-2 flex flex-wrap items-center gap-1.5 border-t pt-2">
					<Button size="sm" tone="secondary" onPress={() => onFocusCenter(selected.id)}>
						<Focus aria-hidden />
						<Trans>设为中心查看</Trans>
					</Button>
					<Button
						size="sm"
						tone="primary"
						onPress={() => onOpen(`/c/${selected.categorySlug}/t/${selected.ref}`)}
					>
						<Trans>打开主题</Trans>
						<ArrowUpRight aria-hidden />
					</Button>
				</div>
			)}
		</div>
	)
}
