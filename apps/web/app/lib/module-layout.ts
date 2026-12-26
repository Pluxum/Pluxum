// The admin's own grouping of modules. Names the app gives a group are English in every language.

export const UNGROUPED_NAME = 'Ungrouped'
export const NEW_GROUP_NAME = 'New group'

export type ModuleGroup = Readonly<{ id: string; name: string; modules: readonly string[] }>

export type ModuleLayout = Readonly<{ groups: readonly ModuleGroup[] }>

/** What the server stores; `layout` is null until someone has arranged the modules. */
export type StoredModuleLayout = Readonly<{ layout: ModuleLayout | null; revision: number }>

/** The layout narrowed to the modules that exist, and the ones it does not place. */
export function arrange(layout: ModuleLayout, present: readonly string[]) {
	const known = new Set(present)
	const groups = layout.groups.map((group) => ({
		...group,
		modules: group.modules.filter((id) => known.has(id)),
	}))
	const placed = new Set(groups.flatMap((group) => group.modules))
	return { groups, rest: present.filter((id) => !placed.has(id)) }
}

/**
 * Puts a module in a group, ahead of `before` or last. A group the layout does not have (null)
 * takes it out of every group.
 */
export function moveModule(
	layout: ModuleLayout,
	id: string,
	to: string | null,
	before: string | null = null,
): ModuleLayout {
	if (before === id) return layout
	return {
		groups: layout.groups.map((group) => {
			const others = group.modules.filter((member) => member !== id)
			if (group.id !== to) return { ...group, modules: others }
			const at = before === null ? -1 : others.indexOf(before)
			return { ...group, modules: others.toSpliced(at < 0 ? others.length : at, 0, id) }
		}),
	}
}

export function moveGroup(layout: ModuleLayout, id: string, to: number): ModuleLayout {
	const moved = layout.groups.find((group) => group.id === id)
	if (!moved) return layout
	const others = layout.groups.filter((group) => group.id !== id)
	return { groups: others.toSpliced(Math.max(0, Math.min(to, others.length)), 0, moved) }
}

export function addGroup(layout: ModuleLayout, id: string, name: string): ModuleLayout {
	return { groups: [...layout.groups, { id, name, modules: [] }] }
}

export function renameGroup(layout: ModuleLayout, id: string, name: string): ModuleLayout {
	return {
		groups: layout.groups.map((group) => (group.id === id ? { ...group, name } : group)),
	}
}

export function removeGroup(layout: ModuleLayout, id: string): ModuleLayout {
	return { groups: layout.groups.filter((group) => group.id !== id) }
}
