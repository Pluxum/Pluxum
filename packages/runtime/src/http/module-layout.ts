// How admins have grouped the modules in the admin sidebar: one layout, shared by all of them.

import { PLUGIN_ID_RE } from '@pluxum/sdk'
import type { Hono } from 'hono'
import { ConfigRevisionConflictError } from '../config/store.ts'
import type { PluxumRuntime } from '../lifecycle/container.ts'

/** Stored beside plugin configs; the colon keeps it apart from every plugin ID. */
const STORE_KEY = 'admin:module-layout'
const MAX_GROUPS = 64
const MAX_MODULES = 1000
const MAX_NAME = 40

export interface ModuleGroup {
	readonly id: string
	readonly name: string
	readonly modules: readonly string[]
}

export interface ModuleLayout {
	readonly groups: readonly ModuleGroup[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The layout in a request body, or `null` when it is not one. */
function parseLayout(raw: unknown): ModuleLayout | null {
	if (!isRecord(raw)) return null
	const { groups } = raw
	if (!Array.isArray(groups) || groups.length > MAX_GROUPS) return null
	const out: ModuleGroup[] = []
	const groupIds = new Set<string>()
	const placed = new Set<string>()
	for (const group of groups as unknown[]) {
		if (!isRecord(group)) return null
		const { id, name, modules } = group
		if (typeof id !== 'string' || !PLUGIN_ID_RE.test(id) || groupIds.has(id)) return null
		if (typeof name !== 'string' || name.trim() === '' || name.length > MAX_NAME) return null
		if (!Array.isArray(modules)) return null
		groupIds.add(id)
		const members: string[] = []
		for (const member of modules as unknown[]) {
			if (typeof member !== 'string' || !PLUGIN_ID_RE.test(member)) return null
			// A module sits in one group.
			if (placed.has(member)) return null
			placed.add(member)
			members.push(member)
		}
		out.push({ id, name: name.trim(), modules: members })
	}
	return placed.size > MAX_MODULES ? null : { groups: out }
}

export function mountModuleLayoutRoutes(
	app: Hono,
	options: { readonly path: string; readonly runtime: PluxumRuntime },
): void {
	const { path, runtime } = options

	app.get(path, async (c) => {
		const stored = await runtime.getConfigStore().get(STORE_KEY)
		return c.json({
			layout: stored ? parseLayout(stored.value) : null,
			revision: stored?.revision ?? 0,
		})
	})

	app.put(path, async (c) => {
		const body: unknown = await c.req.json().catch(() => null)
		const record = isRecord(body) ? body : {}
		const layout = parseLayout(record.layout)
		const expected = record.expectedRevision
		if (!layout || typeof expected !== 'number' || !Number.isInteger(expected) || expected < 0) {
			return c.json({ error: { code: 'bad_request', message: 'Invalid layout' } }, 400)
		}
		try {
			const saved = await runtime.getConfigStore().set(STORE_KEY, layout, expected)
			return c.json({ layout, revision: saved.revision })
		} catch (error) {
			if (!(error instanceof ConfigRevisionConflictError)) throw error
			return c.json(
				{ error: { code: 'layout_conflict', message: '分组已被别处修改，请重试' } },
				409,
			)
		}
	})
}
