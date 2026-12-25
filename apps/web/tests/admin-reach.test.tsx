// The roles pages for a manager who is not an administrator: what the API would refuse is not
// offered, and a refused save says which role and permission it was.
import type { AdminRoleDto, AdminRolesDto, AdminUserPermissionsDto } from '@pluxum/domain'
import { I18nProvider } from '@lingui/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { RoleForm } from '../app/components/admin/role-form'
import { GrantSaveBar } from '../app/components/admin/save-bar'
import { mayStage } from '../app/lib/admin'
import { createI18n } from '../app/lib/i18n'
import { Grants, Roles } from '../app/routes/admin-user'

const roleOf = (id: string, weight: number, grants: AdminRoleDto['grants'] = []): AdminRoleDto => ({
	id,
	name: id,
	description: '',
	i18n: {},
	weight,
	parents: [],
	color: null,
	badge: false,
	builtIn: false,
	memberCount: 0,
	grants,
})
const nodeOf = (node: string) => ({
	node,
	label: `label ${node}`,
	description: '',
	default: null,
	contextual: true,
	guestAllowed: false,
})
const denied = { node: 'site.manage', categoryId: null, value: false, expiresAt: null }

const view: AdminRolesDto = {
	roles: [roleOf('boss', 900), roleOf('wide', 200), roleOf('helper', 100, [denied])],
	groups: [{ id: 'g', label: 'g', nodes: [nodeOf('post.pin'), nodeOf('site.manage')] }],
	categories: [{ id: 'c1', name: 'Cats' }],
	weightRange: { min: 1, max: 999 },
	viewer: {
		admin: false,
		editable: ['helper', 'wide'],
		assignable: ['helper'],
		maxWeight: 499,
		held: { '': ['post.pin'], c1: [] },
	},
}

const may = (roleId: string, node: string, value: boolean | null, categoryId: string | null) =>
	mayStage(view, { roleId, node, categoryId, value })

describe('mayStage', () => {
	it('follows the rules the API checks', () => {
		expect(may('helper', 'post.pin', true, null)).toBe(true)
		// Held on the whole site is not held inside a category that takes it away.
		expect(may('helper', 'post.pin', true, 'c1')).toBe(false)
		expect(may('wide', 'site.manage', true, null)).toBe(false)
		expect(may('wide', 'site.manage', false, null)).toBe(true)
		// Lifting a denial of something the viewer lacks would give it; keeping it is no change.
		expect(may('helper', 'site.manage', null, null)).toBe(false)
		expect(may('helper', 'site.manage', false, null)).toBe(true)
		expect(may('boss', 'post.pin', false, null)).toBe(false)
	})
})

describe('admin pages of a role manager', () => {
	let container: HTMLDivElement
	let root: Root

	beforeEach(() => {
		Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
		container = document.createElement('div')
		document.body.append(container)
		root = createRoot(container)
	})
	afterEach(async () => {
		await act(async () => root.unmount())
		container.remove()
		vi.unstubAllGlobals()
	})

	async function render(node: ReactNode) {
		const router = createMemoryRouter([{ id: 'root', path: '/', element: node }])
		await act(async () => {
			root.render(
				<I18nProvider i18n={createI18n()}>
					<QueryClientProvider client={new QueryClient()}>
						<RouterProvider router={router} />
					</QueryClientProvider>
				</I18nProvider>,
			)
		})
	}
	const optionsOf = (label: string) =>
		[
			...container.querySelectorAll<HTMLOptionElement>(`select[aria-label="${label}"] option`),
		].flatMap((option) => (option.value === '' ? [] : [option.value]))
	const buttons = () => [...container.querySelectorAll('button')].map((item) => item.textContent)
	const held: AdminUserPermissionsDto = {
		roles: [
			{ roleId: 'boss', categoryId: null, expiresAt: null },
			{ roleId: 'wide', categoryId: null, expiresAt: null },
		],
		grants: [denied],
		manageable: true,
	}

	it('offers only roles that may be handed out, and only takes back what it may', async () => {
		await render(<Roles userId="u1" held={held} view={view} />)
		expect(optionsOf('角色')).toEqual(['helper'])
		// `boss` outranks the viewer; `wide` may be taken away but not given anew.
		expect(buttons().filter((text) => text === '撤销')).toHaveLength(1)
		expect(buttons()).not.toContain('期限')
	})

	it('shows an account that outranks the viewer without controls', async () => {
		const outranked = { ...held, manageable: false }
		await render(
			<>
				<Roles userId="u1" held={outranked} view={view} />
				<Grants userId="u1" held={outranked} view={view} />
			</>,
		)
		expect(container.textContent).toContain('boss')
		expect(buttons()).toEqual([])
		expect(container.querySelectorAll('select')).toHaveLength(0)
	})

	it('locks the settings of a role above the viewer and hides parents it may not pass on', async () => {
		await render(<RoleForm view={view} role={view.roles[0]} />)
		expect(container.querySelector('fieldset')?.disabled).toBe(true)
		expect(buttons()).not.toContain('保存')

		await act(async () => root.unmount())
		root = createRoot(container)
		await render(<RoleForm view={view} />)
		expect(container.querySelector<HTMLInputElement>('input[type="number"]')?.max).toBe('499')
		expect(container.textContent).toContain('helper')
		expect(container.textContent).not.toContain('wide')
	})

	it('names the change a batch was refused over', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				Response.json(
					{
						error: {
							code: 'forbidden',
							key: 'role.grant_unheld',
							message: 'no',
							params: { roleId: 'wide', node: 'site.manage', categoryId: 'c1' },
						},
					},
					{ status: 403 },
				),
			),
		)
		const item = { roleId: 'wide', node: 'site.manage', categoryId: 'c1', value: true }
		await render(<GrantSaveBar view={view} draft={new Map([['x', item]])} onReset={() => {}} />)
		await act(async () => {
			;[...container.querySelectorAll('button')].find((b) => b.textContent === '保存')?.click()
			await new Promise((resolve) => setTimeout(resolve, 20))
		})
		expect(container.textContent).toContain(
			'「wide」的「label site.manage」（Cats）：只能授予你自己拥有的权限',
		)
	})
})
