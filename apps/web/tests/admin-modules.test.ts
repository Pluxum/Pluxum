// The status light of a module, and the admins' grouping of them.
import { describe, expect, it } from 'vitest'

import { hasBoardFields, moduleHealth, moduleProblem, modulePath } from '../app/lib/admin-modules'
import type { AdminPluginRecord } from '../app/lib/admin-p4'
import {
	addGroup,
	arrange,
	moveGroup,
	moveModule,
	removeGroup,
	renameGroup,
	type ModuleLayout,
} from '../app/lib/module-layout'

const flagged: AdminPluginRecord['configSchema'] = {
	type: 'object',
	properties: { enabled: { type: 'boolean', default: false, 'x-ui': { moduleSwitch: true } } },
}

const light = (plugin: AdminPluginRecord) => [moduleHealth(plugin), moduleProblem(plugin)]
const members = (next: ModuleLayout) => next.groups.map((group) => group.modules)

describe('a module’s status light', () => {
	it('is grey for a module that is off, its own flag counting', () => {
		expect(light({ id: 'tags', status: 'stopped', enabled: false })).toEqual(['off', undefined])
		expect(light({ id: 'mail', status: 'running', enabled: true, configSchema: flagged })).toEqual([
			'off',
			undefined,
		])
	})

	it('is red for a failure, whatever the switch says', () => {
		expect(light({ id: 'tags', status: 'failed', enabled: false })).toEqual(['error', 'failed'])
	})

	it('is yellow for a module that is on and cannot do its job', () => {
		expect(light({ id: 'push', status: 'missing-deps', enabled: true })).toEqual([
			'attention',
			'missing-deps',
		])
		const mail: AdminPluginRecord = {
			id: 'mail',
			status: 'running',
			enabled: true,
			configSchema: flagged,
			configValue: { enabled: true },
		}
		expect(light(mail)).toEqual(['attention', 'no-smtp'])
		expect(
			light({
				...mail,
				configValue: { enabled: true, host: 'smtp.test', fromAddress: 'a@b.test' },
			}),
		).toEqual(['running', undefined])
		expect(
			light({
				id: 'agents',
				status: 'running',
				enabled: true,
				configValue: { enableAiAssist: true },
			}),
		).toEqual(['attention', 'no-api-key'])
	})
})

describe('module pages', () => {
	it('has the core managed on the site page', () => {
		expect(modulePath('core')).toBe('/admin/site')
		expect(modulePath('a/b')).toBe('/admin/plugins/a%2Fb')
	})

	it('knows which settings need the list of boards', () => {
		const nested: AdminPluginRecord['configSchema'] = {
			type: 'object',
			properties: {
				reactions: {
					type: 'object',
					properties: { useful: { type: 'array', 'x-ui': { widget: 'boards' } } },
				},
			},
		}
		expect(hasBoardFields(nested)).toBe(true)
		expect(hasBoardFields(flagged)).toBe(false)
		expect(hasBoardFields(undefined)).toBe(false)
	})
})

describe('the module layout', () => {
	const layout: ModuleLayout = {
		groups: [
			{ id: 'a', name: 'A', modules: ['one', 'two'] },
			{ id: 'b', name: 'B', modules: ['gone'] },
		],
	}
	it('shows the modules there are, and what no group holds', () => {
		expect(arrange(layout, ['one', 'two', 'three'])).toMatchObject({
			groups: [{ modules: ['one', 'two'] }, { modules: [] }],
			rest: ['three'],
		})
	})

	it('moves a module between and within groups, or out of all', () => {
		expect(members(moveModule(layout, 'two', 'a', 'one'))).toEqual([['two', 'one'], ['gone']])
		expect(members(moveModule(layout, 'one', 'b'))).toEqual([['two'], ['gone', 'one']])
		expect(members(moveModule(layout, 'one', null))).toEqual([['two'], ['gone']])
		expect(moveModule(layout, 'one', 'a', 'one')).toBe(layout)
	})

	it('adds, renames, moves and removes groups', () => {
		const added = addGroup(layout, 'c', 'C')
		expect(added.groups.map((group) => group.id)).toEqual(['a', 'b', 'c'])
		expect(moveGroup(added, 'c', 0).groups.map((group) => group.id)).toEqual(['c', 'a', 'b'])
		expect(moveGroup(added, 'a', 9).groups.map((group) => group.id)).toEqual(['b', 'c', 'a'])
		expect(renameGroup(layout, 'a', 'Z').groups[0]?.name).toBe('Z')
		expect(removeGroup(layout, 'a').groups.map((group) => group.id)).toEqual(['b'])
	})
})
