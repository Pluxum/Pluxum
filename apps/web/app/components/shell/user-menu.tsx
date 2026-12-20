import type { MetaDto, UserDto } from '@pluxum/domain'
import { Dropdown, Popover, Separator } from '@heroui/react'
import { Trans, useLingui } from '@lingui/react/macro'
import {
	Ellipsis,
	Globe,
	Keyboard,
	LogIn,
	LogOut,
	MonitorOff,
	Palette,
	PanelLeftClose,
	PanelLeftOpen,
	Settings,
	ShieldCheck,
	SlidersHorizontal,
	User,
	type LucideIcon,
} from 'lucide-react'
import { Fragment, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'

import {
	ButtonAnchor,
	IconButton,
	BottomSheet,
	KeyboardScope,
	ConfirmDialog,
	Tag,
} from '@pluxum/ui'
import { UserAvatar } from '../forum/user-avatar'
import { NARROW_QUERY, useMediaQuery } from '../../lib/media'
import { roleLabel } from '../../lib/roles'
import { LocaleSwitcher } from './locale-switcher'
import { toggleRail, useRailPreference } from './rail-state'
import { openShortcutSheet } from './shortcut-sheet'
import { ThemeSwatches } from './theme-picker'
import { loginHref } from '../../lib/login'
import { isExtensionRunning } from '../../lib/extensions'

/**
 * Login link, or the signed-in account with its menu. `variant="bar"` is the top bar's avatar
 * button; `variant="rail"` is the account row at the foot of the wide-screen rail (name and role
 * beside the avatar, the menu opening upwards), down to the avatar while the rail shows only icons.
 */
export function UserMenu({
	meta,
	here,
	variant = 'bar',
	collapsed = false,
	compact = false,
	hideGuestLogin = false,
}: {
	meta: MetaDto | null
	here: string
	variant?: Variant
	collapsed?: boolean
	/** Three-column mode with a narrow thread list beside the rail: stay flush within that column. */
	compact?: boolean
	hideGuestLogin?: boolean
}) {
	const { t, i18n } = useLingui()
	const user = meta?.viewer.user
	if (!user) {
		const signInHref = loginHref(meta?.auth, here)
		if (variant === 'rail') {
			return (
				<div className="flex items-center gap-2 overflow-hidden px-3 py-2.5 rail-mini:flex-col">
					{meta?.auth.loginAvailable ? (
						<ButtonAnchor
							data-testid="viewer"
							href={signInHref}
							tone="primary"
							aria-label={t`登录`}
							className="flex-1 rail-mini:w-10 rail-mini:flex-none rail-mini:px-0"
						>
							<LogIn aria-hidden />
							<span className="rail-mini:hidden">
								<Trans>登录</Trans>
							</span>
						</ButtonAnchor>
					) : (
						<span data-testid="viewer" className="text-ink-weak flex-1 text-meta rail-mini:hidden">
							<Trans>未登录</Trans>
						</span>
					)}
					<GuestThemeButton placement={collapsed ? 'right bottom' : 'top end'} />
				</div>
			)
		}
		// Guests have no account menu, and list and thread pages have no footer, so the theme
		// swatches get their own small button here.
		return (
			<>
				<GuestThemeButton placement="bottom end" />
				{hideGuestLogin ? null : meta?.auth.loginAvailable ? (
					// A document navigation: the API may redirect to the identity provider.
					<ButtonAnchor data-testid="viewer" href={signInHref} tone="primary">
						<Trans>登录</Trans>
					</ButtonAnchor>
				) : (
					<span data-testid="viewer" className="text-ink-weak text-meta">
						<Trans>未登录</Trans>
					</span>
				)}
			</>
		)
	}
	// Roles are listed weakest first; prefer the strongest visible (badge or built-in) role.
	const visibleRoleIds = meta.viewer.roles.filter((id) => {
		if (id === 'guest' || id === 'member' || id === 'moderator' || id === 'admin') return true
		return meta.roleList.find((item) => item.id === id)?.badge === true
	})
	const roleId = visibleRoleIds.at(-1) ?? meta.viewer.roles.at(-1)
	const role = roleId === undefined ? undefined : roleLabel(i18n, roleId, meta.roleList)
	const isStaff = meta.viewer.permissions.includes('moderation.reports')
	const moderationActive = isExtensionRunning(meta, 'forum-moderation')
	return (
		<AccountMenu
			user={user}
			role={role}
			showModeration={isStaff && moderationActive}
			showAdmin={meta.viewer.permissions.includes('admin.access')}
			variant={variant}
			collapsed={collapsed}
			compact={compact}
		/>
	)
}

type Variant = 'bar' | 'rail'
type Placement = 'bottom end' | 'top end' | 'top start' | 'right bottom'

function AccountMenu({
	user,
	role,
	showModeration,
	showAdmin,
	variant,
	collapsed,
	compact,
}: {
	user: UserDto
	/** The strongest role's name, in the visitor's language. */
	role: string | undefined
	showModeration: boolean
	showAdmin: boolean
	variant: Variant
	collapsed: boolean
	compact: boolean
}) {
	const { t } = useLingui()
	const name = user.displayName
	const navigate = useNavigate()
	const narrow = useMediaQuery(NARROW_QUERY)
	const railPreference = useRailPreference()
	const [menuOpen, setMenuOpen] = useState(false)
	// Logging out is a plain form post to the API, which answers with a redirect. The menu items
	// submit these forms, so it stays a full navigation that clears the session cookie.
	const logout = useRef<HTMLFormElement>(null)
	const logoutAll = useRef<HTMLFormElement>(null)
	const [confirmLogoutAll, setConfirmLogoutAll] = useState(false)
	const items: ReadonlyArray<{
		id: string
		label: string
		icon: LucideIcon
		group: 'account' | 'staff' | 'signout'
		danger?: boolean
	}> = [
		{ id: 'profile', label: t`个人资料`, icon: User, group: 'account' },
		{ id: 'settings', label: t`设置`, icon: Settings, group: 'account' },
		...(showModeration
			? [{ id: 'moderation', label: t`审核`, icon: ShieldCheck, group: 'staff' as const }]
			: []),
		...(showAdmin
			? [{ id: 'admin', label: t`管理`, icon: SlidersHorizontal, group: 'staff' as const }]
			: []),
		{ id: 'logout', label: t`退出`, icon: LogOut, group: 'signout' },
		{ id: 'logout-all', label: t`退出所有设备`, icon: MonitorOff, group: 'signout', danger: true },
	]
	const act = (key: string) => {
		if (key === 'profile') void navigate(`/u/${user.handle}`, { viewTransition: true })
		if (key === 'settings')
			void navigate(`/u/${user.handle}?tab=settings`, { viewTransition: true })
		if (key === 'moderation') void navigate('/moderation', { viewTransition: true })
		if (key === 'admin') void navigate('/admin', { viewTransition: true })
		if (key === 'logout') logout.current?.requestSubmit()
		if (key === 'logout-all') setConfirmLogoutAll(true)
	}
	const triggerClass =
		'hover:bg-hover active:bg-pressed size-control flex cursor-pointer items-center justify-center rounded-[2px] outline-none data-[focus-visible=true]:outline-2 data-[focus-visible=true]:outline-[var(--c-accent)] focus-visible:outline-2 focus-visible:outline-[var(--c-accent)]'
	const header = (
		<div className="flex min-w-0 items-center gap-2.5">
			<UserAvatar user={user} size="lg" />
			<div className="min-w-0 flex-1">
				<div className="flex min-w-0 items-center gap-1.5">
					<p className="text-ink-strong truncate font-bold">{name}</p>
					{role !== undefined && (
						<Tag tone="neutral" className="h-[18px] px-1.5 text-micro">
							{role}
						</Tag>
					)}
				</div>
				<p className="text-ink-faint truncate text-micro">@{user.handle}</p>
			</div>
		</div>
	)
	const forms = (
		<>
			<form ref={logout} method="post" action="/api/forum/auth/logout" hidden />
			<form ref={logoutAll} method="post" action="/api/forum/auth/logout-all" hidden />
			<ConfirmDialog
				isOpen={confirmLogoutAll}
				onOpenChange={setConfirmLogoutAll}
				title={t`退出所有设备？`}
				body={t`当前浏览器及其他所有已登录终端都将退出，需重新登录。`}
				confirmLabel={t`全部退出`}
				onConfirm={() => {
					logoutAll.current?.requestSubmit()
				}}
			/>
		</>
	)

	// Phones: a bottom sheet, like every other overlay there, with rows sized for a thumb. (The rail
	// only shows on wide screens.)
	if (narrow && variant === 'bar') {
		return (
			<>
				{forms}
				<NarrowAccountMenu
					label={t`账号：${name}`}
					triggerClass={triggerClass}
					user={user}
					header={header}
					items={items}
					onAction={act}
				/>
			</>
		)
	}

	const menuList = (
		<Dropdown.Menu aria-label={t`账号`} onAction={(key) => act(String(key))} className="p-1.5">
			{items.map((item, index) => {
				const prev = index > 0 ? items[index - 1] : undefined
				const divider = prev !== undefined && prev.group !== item.group
				const Icon = item.icon
				return (
					<Fragment key={item.id}>
						{divider && <Separator className="my-1.5" />}
						<Dropdown.Item
							id={item.id}
							textValue={item.label}
							variant={item.danger ? 'danger' : 'default'}
							className={`flex items-center gap-2.5 px-2 py-1.5 ${
								item.danger
									? 'text-[color-mix(in_srgb,var(--c-danger)_55%,var(--c-text-strong))]'
									: ''
							}`}
						>
							<Icon
								aria-hidden
								size={15}
								className={`shrink-0 ${item.danger ? 'opacity-85' : 'text-ink-weak'}`}
							/>
							<span className="min-w-0 flex-1 truncate">{item.label}</span>
						</Dropdown.Item>
					</Fragment>
				)
			})}
		</Dropdown.Menu>
	)

	const railWidePopover = (
		<div className="grid w-[436px] grid-cols-[196px_1fr]">
			<div className="min-w-0">{menuList}</div>
			<div className="border-line-soft bg-page/45 flex min-w-0 flex-col border-l">
				<div className="border-line-soft border-b px-3.5 py-3">{header}</div>
				<div className="border-line-soft flex flex-col gap-2.5 border-b px-3.5 py-3">
					<div className="flex items-center justify-between gap-3">
						<span className="text-ink-weak flex items-center gap-2 text-meta">
							<Palette aria-hidden size={14} className="text-ink-faint shrink-0" />
							<Trans context="colour theme">主题</Trans>
						</span>
						<ThemeSwatches />
					</div>
					<div className="flex items-center justify-between gap-3">
						<span className="text-ink-weak flex items-center gap-2 text-meta">
							<Globe aria-hidden size={14} className="text-ink-faint shrink-0" />
							<Trans>语言</Trans>
						</span>
						<LocaleSwitcher />
					</div>
				</div>
				<div className="flex flex-col gap-0.5 p-1.5">
					<button
						type="button"
						onClick={() => {
							setMenuOpen(false)
							openShortcutSheet()
						}}
						className="text-ink-weak hover:bg-hover hover:text-ink-strong flex h-control w-full cursor-pointer items-center gap-2 rounded-[2px] px-2 text-meta"
					>
						<Keyboard aria-hidden size={14} className="text-ink-faint shrink-0" />
						<span className="flex-1 text-left">
							<Trans>快捷键</Trans>
						</span>
						<kbd className="border-line bg-page text-ink-faint rounded-[2px] border px-1 font-mono text-micro leading-4">
							?
						</kbd>
					</button>
					<button
						type="button"
						onClick={() => {
							setMenuOpen(false)
							toggleRail(railPreference)
						}}
						className="text-ink-weak hover:bg-hover hover:text-ink-strong flex h-control w-full cursor-pointer items-center gap-2 rounded-[2px] px-2 text-meta"
					>
						{collapsed ? (
							<>
								<PanelLeftOpen aria-hidden size={14} className="text-ink-faint shrink-0" />
								<span className="flex-1 text-left">
									<Trans>展开侧栏</Trans>
								</span>
							</>
						) : (
							<>
								<PanelLeftClose aria-hidden size={14} className="text-ink-faint shrink-0" />
								<span className="flex-1 text-left">
									<Trans>收起侧栏</Trans>
								</span>
							</>
						)}
						<kbd className="border-line bg-page text-ink-faint rounded-[2px] border px-1 font-mono text-micro leading-4">
							\
						</kbd>
					</button>
				</div>
			</div>
		</div>
	)

	const dropdown = (
		<Dropdown isOpen={menuOpen} onOpenChange={setMenuOpen}>
			{variant === 'rail' ? (
				// The rail's foot: who is signed in, the whole row opening the menu.
				<Dropdown.Trigger
					data-testid="viewer"
					aria-label={t`账号：${name}`}
					className="hover:bg-hover active:bg-pressed flex h-11 w-full cursor-pointer items-center gap-2.5 overflow-hidden rounded-[2px] px-1.5 text-left whitespace-nowrap outline-none data-[focus-visible=true]:outline-2 data-[focus-visible=true]:-outline-offset-2 data-[focus-visible=true]:outline-[var(--c-accent)]"
				>
					<UserAvatar user={user} />
					<span className="min-w-0 flex-1 leading-tight transition-opacity duration-200 rail-mini:opacity-0">
						<span className="text-ink-strong block truncate font-bold">{name}</span>
						{role !== undefined && <span className="text-ink-weak block text-meta">{role}</span>}
					</span>
					<Ellipsis
						aria-hidden
						size={16}
						className="text-ink-weak shrink-0 transition-opacity duration-200 rail-mini:opacity-0"
					/>
				</Dropdown.Trigger>
			) : (
				// Only the avatar: name and role are inside the menu.
				<Dropdown.Trigger
					data-testid="viewer"
					aria-label={t`账号：${name}`}
					className={triggerClass}
				>
					<UserAvatar user={user} size="lg" />
				</Dropdown.Trigger>
			)}
			{variant === 'rail' ? (
				<Dropdown.Popover
					placement="right bottom"
					offset={12}
					className={`popover-motion overflow-hidden rounded-l-none border-l-0 p-0 ${
						compact ? 'w-[280px] xl:w-[320px] 2xl:w-[380px]' : 'w-[436px]'
					}`}
				>
					{compact ? (
						<>
							<div className="border-line-soft border-b px-3.5 py-2.5">{header}</div>
							{menuList}
							<div className="border-line-soft bg-page/45 flex items-center justify-between gap-2 border-t px-3.5 py-2.5">
								<ThemeSwatches />
								<LocaleSwitcher />
							</div>
						</>
					) : (
						railWidePopover
					)}
				</Dropdown.Popover>
			) : (
				<Dropdown.Popover
					placement="bottom end"
					className="popover-motion min-w-60 overflow-hidden p-0"
				>
					<div className="border-line-soft border-b px-3.5 py-3">{header}</div>
					{menuList}
					<div className="border-line-soft bg-page/45 flex flex-col gap-2 border-t px-3.5 py-2.5">
						<div className="flex items-center justify-between gap-3">
							<span className="text-ink-weak flex items-center gap-2 text-meta">
								<Palette aria-hidden size={14} className="text-ink-faint shrink-0" />
								<Trans context="colour theme">主题</Trans>
							</span>
							<ThemeSwatches />
						</div>
						<div className="flex items-center justify-between gap-3">
							<span className="text-ink-weak flex items-center gap-2 text-meta">
								<Globe aria-hidden size={14} className="text-ink-faint shrink-0" />
								<Trans>语言</Trans>
							</span>
							<LocaleSwitcher />
						</div>
					</div>
				</Dropdown.Popover>
			)}
		</Dropdown>
	)

	return (
		<>
			{forms}
			{variant === 'rail' ? <div className="px-3 py-2">{dropdown}</div> : dropdown}
		</>
	)
}

function NarrowAccountMenu({
	label,
	triggerClass,
	user,
	header,
	items,
	onAction,
}: {
	label: string
	triggerClass: string
	user: UserDto
	header: React.ReactNode
	items: ReadonlyArray<{
		id: string
		label: string
		icon: LucideIcon
		group: 'account' | 'staff' | 'signout'
		danger?: boolean
	}>
	onAction: (key: string) => void
}) {
	const { t } = useLingui()
	const [open, setOpen] = useState(false)
	// Close when the page changes underneath it (the profile item navigates).
	const pageKey = useLocation().key
	const [trackedPage, setTrackedPage] = useState(pageKey)
	if (trackedPage !== pageKey) {
		setTrackedPage(pageKey)
		if (open) setOpen(false)
	}
	return (
		<>
			<button
				type="button"
				data-testid="viewer"
				aria-label={label}
				aria-haspopup="dialog"
				className={triggerClass}
				onClick={() => setOpen(true)}
			>
				<UserAvatar user={user} size="lg" />
			</button>
			<BottomSheet isOpen={open} onOpenChange={setOpen} title={t`账号`} bodyClassName="py-1">
				{(close) => (
					<>
						<div className="border-line border-b px-4 pt-2 pb-3">{header}</div>
						<ul className="divide-line-soft divide-y">
							{items.map((item, index) => {
								const prev = index > 0 ? items[index - 1] : undefined
								const sectionBreak = prev !== undefined && prev.group !== item.group
								const Icon = item.icon
								return (
									<li key={item.id} className={sectionBreak ? 'border-t-4 border-t-line-soft' : ''}>
										<button
											type="button"
											className={`hover:bg-hover active:bg-pressed flex h-12 w-full cursor-pointer items-center gap-3 px-4 text-left text-ui ${
												item.danger
													? 'text-[color-mix(in_srgb,var(--c-danger)_55%,var(--c-text-strong))]'
													: 'text-ink'
											}`}
											onClick={() => {
												close()
												onAction(item.id)
											}}
										>
											<Icon
												aria-hidden
												size={16}
												className={`shrink-0 ${item.danger ? 'opacity-85' : 'text-ink-weak'}`}
											/>
											<span className="min-w-0 flex-1 truncate">{item.label}</span>
										</button>
									</li>
								)
							})}
						</ul>
						<div className="border-line-soft bg-page/45 flex flex-col gap-3 border-t px-4 py-3">
							<div className="flex items-center justify-between gap-3">
								<span className="text-ink-weak flex items-center gap-2 text-meta">
									<Palette aria-hidden size={15} className="text-ink-faint shrink-0" />
									<Trans context="colour theme">主题</Trans>
								</span>
								<ThemeSwatches />
							</div>
							<div className="flex items-center justify-between gap-3">
								<span className="text-ink-weak flex items-center gap-2 text-meta">
									<Globe aria-hidden size={15} className="text-ink-faint shrink-0" />
									<Trans>语言</Trans>
								</span>
								<LocaleSwitcher />
							</div>
						</div>
					</>
				)}
			</BottomSheet>
		</>
	)
}

function GuestThemeButton({ placement }: { placement: Placement }) {
	const { t } = useLingui()
	return (
		<Popover>
			<IconButton label={t`主题与语言`} className="text-ink-weak hover:text-ink-strong">
				<Palette aria-hidden />
			</IconButton>
			<Popover.Content placement={placement} className="p-0">
				<Popover.Dialog
					aria-label={t`主题与语言`}
					className="flex flex-col gap-2.5 px-3 py-2.5 outline-none"
				>
					<KeyboardScope>
						<div className="flex items-center justify-between gap-3">
							<span className="text-ink-weak text-meta">
								<Trans context="colour theme">主题</Trans>
							</span>
							<ThemeSwatches />
						</div>
						<div className="flex items-center justify-between gap-3">
							<span className="text-ink-weak text-meta">
								<Trans>语言</Trans>
							</span>
							<LocaleSwitcher />
						</div>
					</KeyboardScope>
				</Popover.Dialog>
			</Popover.Content>
		</Popover>
	)
}
