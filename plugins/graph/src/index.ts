import { isEntityId, type Principal } from '@pluxum/domain'
import { ForumApiPlugin } from '@pluxum/api'
import { ForumCorePlugin, type ForumResult } from '@pluxum/core'
import { ForumForksPlugin } from '@pluxum/forks'
import { ForumQuotesPlugin } from '@pluxum/quotes'
import { BasePlugin, defineServiceRef, Plugin } from '@pluxel/core'
import { Result } from '@pluxel/core/better-result'
import type { Workbench } from '@pluxel/workbench'
import { Type, type Static } from 'typebox'
import { GraphWorkbench, type GraphStatus } from './workbench'

const WorkbenchRef = defineServiceRef<Workbench>()

export const GRAPH_EXT_ID = 'forum-graph'

const NodeDto = Type.Object({
	id: Type.String(),
	ref: Type.String(),
	title: Type.String(),
	categorySlug: Type.String(),
	categoryName: Type.String(),
	replyCount: Type.Integer(),
})

const EdgeDto = Type.Object({
	sourceId: Type.String(),
	targetId: Type.String(),
	kind: Type.Union([Type.Literal('quote'), Type.Literal('fork')]),
	weight: Type.Integer(),
})

const GraphDto = Type.Object({
	centerId: Type.Union([Type.String(), Type.Null()]),
	nodes: Type.Array(NodeDto),
	edges: Type.Array(EdgeDto),
})

const NeighborhoodInput = Type.Object({
	threadId: Type.String({ maxLength: 64 }),
	depth: Type.Optional(Type.Union([Type.Literal('1'), Type.Literal('2')])),
})

const OverviewInput = Type.Object({
	categorySlug: Type.Optional(Type.String({ maxLength: 64 })),
	limit: Type.Optional(Type.String({ maxLength: 8 })),
})

type RawEdge = Readonly<{
	sourceThreadId: string
	targetThreadId: string
	kind: 'quote' | 'fork'
	weight: number
}>

/**
 * Thread relationship graph (帖子关系图谱).
 * Combines quote and fork edges across the forum, filtered strictly through the viewer's
 * category visibility so secret categories never leak.
 */
@Plugin({ displayName: 'Pluxum Graph' })
export class ForumGraphPlugin extends BasePlugin {
	constructor(
		private readonly core: ForumCorePlugin,
		private readonly api: ForumApiPlugin,
		private readonly quotes: ForumQuotesPlugin,
		private readonly forks: ForumForksPlugin,
	) {
		super()
	}

	protected override init(): void {
		this.ctx.effects.defer(
			this.core.registerUiSlots({
				id: GRAPH_EXT_ID,
				slots: ['thread.sidebar'],
			}),
		)
		this.ctx.effects.defer(
			this.core.registerPaletteCommands({
				id: GRAPH_EXT_ID,
				commands: [
					{
						id: 'graph',
						label: '帖子关系图谱',
						keywords: ['图谱', '关系', 'graph', 'network'],
						href: '/graph',
					},
				],
			}),
		)
		this.ctx.effects.defer(
			this.api.registerExtAction({
				extId: GRAPH_EXT_ID,
				action: 'neighborhood',
				method: 'GET',
				login: false,
				input: NeighborhoodInput,
				output: GraphDto,
				handle: ({ principal, input }) =>
					this.neighborhood(principal, input.threadId, input.depth === '2' ? 2 : 1),
			}),
		)
		this.ctx.effects.defer(
			this.api.registerExtAction({
				extId: GRAPH_EXT_ID,
				action: 'overview',
				method: 'GET',
				login: false,
				input: OverviewInput,
				output: GraphDto,
				handle: ({ principal, input }) => {
					const rawLimit = Number.parseInt(input.limit ?? '80', 10)
					const limit = Number.isSafeInteger(rawLimit) ? Math.min(Math.max(1, rawLimit), 200) : 80
					return this.overview(principal, input.categorySlug, limit)
				},
			}),
		)

		this.ctx.service(WorkbenchRef)?.publish(GraphWorkbench, {
			graph: () => ({ load: async () => ({ status: await this.workbenchStatus() }) }),
		})
	}

	private async workbenchStatus(): Promise<GraphStatus> {
		const [quoteList, forkList] = await Promise.all([
			this.quotes.listEdges({ limit: 500 }),
			this.forks.listEdges({ limit: 500 }),
		])
		return { quoteEdges: quoteList.length, forkEdges: forkList.length }
	}

	private async collectEdgesFor(threadIds?: readonly string[], limit = 120): Promise<RawEdge[]> {
		const [q, f] = await Promise.all([
			this.quotes.listEdges({ threadIds, limit }),
			this.forks.listEdges({ threadIds, limit }),
		])
		return [
			...q.map((e) => ({
				sourceThreadId: e.sourceThreadId,
				targetThreadId: e.targetThreadId,
				kind: 'quote' as const,
				weight: e.count,
			})),
			...f.map((e) => ({
				sourceThreadId: e.sourceThreadId,
				targetThreadId: e.targetThreadId,
				kind: 'fork' as const,
				weight: e.count,
			})),
		]
	}

	private async materialize(
		principal: Principal,
		centerId: string | null,
		candidateIds: readonly string[],
		rawEdges: readonly RawEdge[],
		categorySlug?: string,
	): Promise<Static<typeof GraphDto>> {
		const ids = [...new Set(candidateIds.filter(isEntityId))]
		if (ids.length === 0) return { centerId, nodes: [], edges: [] }
		const summaries = await this.core.getThreadSummaries(principal, ids)
		const filteredNodes = categorySlug
			? summaries.filter((t) => t.category.slug === categorySlug)
			: summaries
		const visibleSet = new Set((categorySlug ? summaries : filteredNodes).map((t) => t.id))
		const inCategorySet = new Set(filteredNodes.map((t) => t.id))

		const seenEdges = new Set<string>()
		const edges: Array<Static<typeof EdgeDto>> = []
		const connectedIds = new Set<string>(inCategorySet)
		for (const edge of rawEdges) {
			if (!visibleSet.has(edge.sourceThreadId) || !visibleSet.has(edge.targetThreadId)) continue
			if (
				categorySlug &&
				!inCategorySet.has(edge.sourceThreadId) &&
				!inCategorySet.has(edge.targetThreadId)
			) {
				continue
			}
			const key = `${edge.kind}:${edge.sourceThreadId}:${edge.targetThreadId}`
			if (seenEdges.has(key)) continue
			seenEdges.add(key)
			connectedIds.add(edge.sourceThreadId)
			connectedIds.add(edge.targetThreadId)
			edges.push({
				sourceId: edge.sourceThreadId,
				targetId: edge.targetThreadId,
				kind: edge.kind,
				weight: edge.weight,
			})
		}

		return {
			centerId,
			nodes: summaries
				.filter((t) => (categorySlug ? connectedIds.has(t.id) : visibleSet.has(t.id)))
				.map((t) => ({
					id: t.id,
					ref: t.ref,
					title: t.title || '动态',
					categorySlug: t.category.slug,
					categoryName: t.category.name,
					replyCount: t.replyCount,
				})),
			edges,
		}
	}

	async neighborhood(
		principal: Principal,
		threadRef: string,
		depth: 1 | 2 = 1,
	): Promise<ForumResult<Static<typeof GraphDto>>> {
		const located = await this.core.locateThread(principal, threadRef)
		if (located.isErr()) return Result.err(located.error)
		const centerId = located.value.threadId

		const hop1 = await this.collectEdgesFor([centerId], 100)
		const frontier = new Set<string>([centerId])
		for (const e of hop1) {
			frontier.add(e.sourceThreadId)
			frontier.add(e.targetThreadId)
		}

		let allEdges = hop1
		if (depth === 2 && frontier.size > 1) {
			const hop2 = await this.collectEdgesFor([...frontier], 150)
			allEdges = [...hop1, ...hop2]
			for (const e of hop2) {
				frontier.add(e.sourceThreadId)
				frontier.add(e.targetThreadId)
			}
		}

		return Result.ok(await this.materialize(principal, centerId, [...frontier], allEdges))
	}

	async overview(
		principal: Principal,
		categorySlug?: string,
		limit = 80,
	): Promise<ForumResult<Static<typeof GraphDto>>> {
		const edges = await this.collectEdgesFor(undefined, limit)
		const nodeIds = new Set<string>()
		for (const e of edges) {
			nodeIds.add(e.sourceThreadId)
			nodeIds.add(e.targetThreadId)
		}
		return Result.ok(await this.materialize(principal, null, [...nodeIds], edges, categorySlug))
	}
}
