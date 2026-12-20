// @vitest-environment happy-dom
import { Dropdown, Separator } from '@heroui/react'
import { ActionMenu } from '@pluxum/ui'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)

afterEach(() => {
	document.body.innerHTML = ''
})

describe('Dropdown menus with separators', () => {
	it('keeps every ActionMenu item rendered across group separators', async () => {
		const onDelete = vi.fn<() => void>()
		const host = document.createElement('div')
		document.body.appendChild(host)
		const root = createRoot(host)

		await act(async () => {
			root.render(
				<ActionMenu
					label="帖子操作"
					items={[
						{ id: 'copy', label: '复制链接', onAction: vi.fn<() => void>() },
						{ id: 'edit', label: '编辑', onAction: vi.fn<() => void>() },
						{ id: 'delete', label: '删除', danger: true, onAction: onDelete },
					]}
				/>,
			)
		})

		const trigger = host.querySelector('button[aria-label="帖子操作"]')
		expect(trigger).not.toBeNull()
		await act(async () => {
			trigger?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
		})

		const menuItems = [...document.querySelectorAll('[role="menuitem"]')].map((el) =>
			el.textContent?.trim(),
		)
		expect(menuItems).toEqual(['复制链接', '编辑', '删除'])
		expect(document.querySelectorAll('[role="separator"]').length).toBe(1)

		await act(async () => {
			root.unmount()
		})
	})

	it('renders grouped account menu items including logout after HeroUI Separator', async () => {
		const host = document.createElement('div')
		document.body.appendChild(host)
		const root = createRoot(host)

		await act(async () => {
			root.render(
				<Dropdown defaultOpen>
					<Dropdown.Trigger>avatar</Dropdown.Trigger>
					<Dropdown.Popover>
						<Dropdown.Menu aria-label="账号">
							<Dropdown.Item id="profile" textValue="个人资料">
								个人资料
							</Dropdown.Item>
							<Separator className="my-1" />
							<Dropdown.Item id="logout" textValue="退出">
								退出
							</Dropdown.Item>
							<Dropdown.Item id="logout-all" textValue="退出所有设备" variant="danger">
								退出所有设备
							</Dropdown.Item>
						</Dropdown.Menu>
					</Dropdown.Popover>
				</Dropdown>,
			)
		})

		const menuItems = [...document.querySelectorAll('[role="menuitem"]')].map((el) =>
			el.textContent?.trim(),
		)
		expect(menuItems).toEqual(['个人资料', '退出', '退出所有设备'])
		expect(document.querySelectorAll('[role="separator"]').length).toBe(1)

		await act(async () => {
			root.unmount()
		})
	})
})
