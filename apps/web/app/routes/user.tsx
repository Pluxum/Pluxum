import { parseThreadRef, type CategoryDto, type UserDto } from '@pluxum/domain'
import { msg } from '@lingui/core/macro'
import { CalendarDays, MessagesSquare } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import {
	data,
	Form,
	redirect,
	useNavigation,
	useParams,
	useRouteLoaderData,
	useSearchParams,
} from 'react-router'
import { Trans, useLingui } from '@lingui/react/macro'

import type { Route } from './+types/user'
import type { loader as stageLoader } from './forum-stage'
import { NoteCard } from '../components/forum/note-card'
import { ThreadRow } from '../components/forum/rows'
import { UserAvatar } from '../components/forum/user-avatar'
import {
	FoldListButton,
	StageLink,
	StageSplit,
	useOpenThreadRef,
	useStageLinks,
} from '../components/stage/stage'
import { Button } from '../components/ui/button'
import {
	EmptyState,
	FormError,
	PaneBar,
	Panel,
	TabIndicator,
	Tag,
	Timestamp,
} from '../components/ui/display'
import { TextInputField } from '../components/ui/field'
import { Pager } from '../components/ui/pager'
import { forumApi, orThrow, textField } from '../lib/forum-api.server'
import {
	defineStage,
	isDetailPath,
	LIST_PAGE_PARAM,
	listPageOf,
	listPathOf,
	listShouldRevalidate,
} from '../lib/stage'
import type { loader as rootLoader } from '../root'
import { ProfileCollections } from '../slots/forum-collections/collections'
import { ProfileSlots, useHasProfileSection, UserHeaderSlots } from '../slots/slots'
import { badgeRoles, roleLabel } from '../lib/roles'
import { RoleDot, RoleManager } from '../components/forum/role-manager'
import { pageTitle } from '../lib/site'

/** `?tab=notes` lists the member's notes instead of their topics; threads opened beside keep it. */
const PROFILE_CARRY = ['tab'] as const

export const handle = defineStage({
	layer: 'list',
	nav: true,
	backLabel: msg`返回主页`,
	carry: PROFILE_CARRY,
})

export function meta({ loaderData, matches }: Route.MetaArgs): Route.MetaDescriptors {
	const title = pageTitle(matches[0].loaderData, loaderData?.user.displayName)
	if (!loaderData || loaderData.ghost) return [{ title }]
	return [
		{ title },
		{
			tagName: 'link',
			rel: 'alternate',
			type: 'application/atom+xml',
			href: `/u/${loaderData.user.handle}/feed.xml`,
			title: loaderData.user.displayName,
		},
	]
}

export async function loader({ request, params, url: location }: Route.LoaderArgs) {
	// Not `request.url`: on a client navigation that is the `.data` URL, no place to redirect to.
	const url = new URL(location)
	const detailOpen = isDetailPath(url.pathname)
	const kind = url.searchParams.get('tab') === 'notes' ? 'note' : 'topic'
	const profile = orThrow(
		await forumApi.userProfile(request, params.userId, listPageOf(url, detailOpen), kind),
	)
	if (params.userId !== profile.user.handle) {
		const suffix = detailOpen && params.id !== undefined ? `/t/${params.id}` : ''
		throw redirect(`/u/${profile.user.handle}${suffix}${url.search}`)
	}
	return profile
}

const baseShouldRevalidate = listShouldRevalidate(PROFILE_CARRY)

function isNotesTab(url: URL): boolean {
	return url.searchParams.get('tab') === 'notes'
}

export const shouldRevalidate = (
	args: Parameters<ReturnType<typeof listShouldRevalidate>>[0],
): boolean => {
	const base = baseShouldRevalidate(args)
	if (!base) return false
	const { currentUrl, nextUrl, formMethod } = args
	if (formMethod && formMethod !== 'GET') return base
	const sameUrl =
		currentUrl.pathname === nextUrl.pathname &&
		currentUrl.search === nextUrl.search &&
		currentUrl.hash === nextUrl.hash
	if (sameUrl) return base
	if (
		listPathOf(currentUrl.pathname) === listPathOf(nextUrl.pathname) &&
		listPageOf(currentUrl, isDetailPath(currentUrl.pathname)) ===
			listPageOf(nextUrl, isDetailPath(nextUrl.pathname)) &&
		!isNotesTab(currentUrl) &&
		!isNotesTab(nextUrl)
	) {
		return false
	}
	return base
}

type ActionFailure = Readonly<{ error: string }>

export async function action({ request, params }: Route.ActionArgs) {
	const form = await request.formData()
	const displayName = textField(form, 'displayName')
	const nextHandle = textField(form, 'handle').trim()
	const result = await forumApi.updateProfile(request, params.userId, {
		displayName,
		...(nextHandle === '' ? {} : { handle: nextHandle }),
	})
	if (result.ok) {
		if (result.value.handle !== params.userId) {
			// Keep the thread that was open beside the profile (the form posts to the profile route,
			// so it says which one) across the move to the new address.
			const openThread = parseThreadRef(textField(form, 'openThread'))
				? textField(form, 'openThread')
				: ''
			const suffix = openThread === '' ? '' : `/t/${openThread}`
			return redirect(`/u/${result.value.handle}${suffix}`)
		}
		return null
	}
	const failure: ActionFailure = { error: result.error.message }
	return data(failure, { status: result.status })
}

export default function UserProfile({ loaderData, actionData }: Route.ComponentProps) {
	const { t, i18n } = useLingui()
	const { user, roles, createdAt, threadCount, noteCount, postCount, threads, can, ghost } =
		loaderData
	const [searchParams] = useSearchParams()
	const forum = useRouteLoaderData<typeof rootLoader>('root')?.meta
	const collectionsOn =
		forum?.uiSlots.some(
			(slot) => slot.slot === 'user.profile.tabs' && slot.extId === 'forum-collections',
		) === true
	const isSelf = forum?.viewer.user?.id === user.id
	const hasAbout = useHasProfileSection('about')
	const hasSettingsSection = useHasProfileSection('settings')
	const hasSettings = (isSelf || can.edit) && hasSettingsSection
	const rawTab = searchParams.get('tab')
	const tab: 'topics' | 'notes' | 'collections' | 'about' | 'settings' =
		rawTab === 'notes'
			? 'notes'
			: collectionsOn && rawTab === 'collections'
				? 'collections'
				: hasAbout && rawTab === 'about'
					? 'about'
					: hasSettings && rawTab === 'settings'
						? 'settings'
						: 'topics'
	// The profile identity the edit form was opened for. A saved change differs from it, closing it.
	const userName = user.displayName
	const profileIdentity = `${user.handle}:${user.displayName}`
	const [renamingFrom, setRenamingFrom] = useState<string | undefined>(undefined)
	const renaming = renamingFrom === profileIdentity
	// Roles that show as badges, strongest first; members are the default and need no tag.
	const roleList = forum?.roleList ?? []
	const shownRoles = badgeRoles(roles, roleList)
	const manageRoles = forum?.viewer.can.manageRoles === true && !ghost && !isSelf
	const openRef = useOpenThreadRef()
	const { detail } = useStageLinks()
	const categories = useRouteLoaderData<typeof stageLoader>('routes/forum-stage')?.categories

	return (
		<StageSplit label={t`${userName} 的主页`} short={user.displayName}>
			{(detailOpen) =>
				detailOpen ? (
					<>
						{/* The list's head beside a detail: whose threads, and the way to fold the list away. */}
						<PaneBar className="gap-2.5!">
							<UserAvatar user={user} size="sm" />
							<div className="min-w-0 flex-1 leading-tight">
								<p className="text-ink-strong truncate font-bold">{user.displayName}</p>
								{!ghost && (
									<p className="text-ink-weak text-meta tabular-nums">
										{tab === 'notes' ? t`${noteCount} 动态` : t`${threadCount} 主题`}
									</p>
								)}
							</div>
							<FoldListButton />
						</PaneBar>
						<UserThreads
							threads={threads}
							categories={categories}
							activeId={openRef}
							detail={detail}
						/>
					</>
				) : (
					<>
						{/* The pane's head (wide screens); the card right below says whose page it is. */}
						<PaneBar>
							<p className="text-ink-strong text-heading font-bold">
								<Trans>主页</Trans>
							</p>
						</PaneBar>
						<Panel className="mb-6 flex flex-wrap items-start gap-4 px-4 py-4">
							<UserAvatar user={user} size="xl" />
							<div className="min-w-0 flex-1 basis-56">
								{renaming ? (
									<RenameUser
										name={user.displayName}
										userHandle={user.handle}
										max={forum?.limits.displayNameMax}
										handleMax={forum?.limits.handleMax}
										error={actionData?.error}
										onCancel={() => setRenamingFrom(undefined)}
									/>
								) : (
									<>
										<div className="flex flex-wrap items-center gap-2">
											<h1 className="text-ink-strong text-[20px] leading-snug font-bold break-words">
												{user.displayName}
											</h1>
											<span className="text-ink-weak font-mono text-meta">@{user.handle}</span>
											{shownRoles.map((role) => (
												<Tag key={role.id} tone="accent">
													<RoleDot role={role} />
													{roleLabel(i18n, role.id, roleList)}
												</Tag>
											))}
											{isSelf && (
												<Tag>
													<Trans>我</Trans>
												</Tag>
											)}
										</div>
										{/* Ghost holds deleted accounts' posts: only its name is shown. */}
										{!ghost && (
											<>
												<p className="text-ink-weak mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-meta">
													<span className="flex items-center gap-1">
														<CalendarDays aria-hidden size={12} />
														<Trans>加入于</Trans> <Timestamp iso={createdAt} />
													</span>
													<span className="tabular-nums">{t`${threadCount} 主题`}</span>
													<span className="tabular-nums">{t`${noteCount} 动态`}</span>
													<span className="tabular-nums">{t`${postCount} 回复`}</span>
												</p>
												<UserHeaderSlots user={user} />
											</>
										)}
									</>
								)}
							</div>
							{can.edit && !renaming && (
								<Button tone="ghost" size="sm" onPress={() => setRenamingFrom(profileIdentity)}>
									<Trans>编辑资料</Trans>
								</Button>
							)}
						</Panel>

						{!ghost && (
							<div className="flex flex-col gap-6">
								<ProfileSlots profile={loaderData} section="status" />
								{manageRoles && <RoleManager userId={user.id} roles={roleList} />}
								<section>
									<ProfileListTabs
										user={user}
										tab={tab}
										collectionsOn={collectionsOn}
										hasAbout={hasAbout}
										hasSettings={hasSettings}
									/>
									{/* Its own view-transition name: switching tabs moves only this (`tab` motion). */}
									<div className="[view-transition-name:stage-tab-content]">
										{tab === 'collections' ? (
											<ProfileCollections profile={loaderData} />
										) : tab === 'about' ? (
											<div className="flex flex-col gap-6 pt-2">
												<ProfileSlots profile={loaderData} section="about" />
											</div>
										) : tab === 'settings' ? (
											<div className="flex flex-col gap-6 pt-2">
												<ProfileSlots profile={loaderData} section="settings" />
											</div>
										) : (
											<UserThreads
												threads={threads}
												categories={categories}
												activeId={openRef}
												detail={detail}
											/>
										)}
									</div>
								</section>
							</div>
						)}
					</>
				)
			}
		</StageSplit>
	)
}

/** Topics, notes, collections, profile details or settings: links, so each view is a URL of its own. */
function ProfileListTabs({
	user,
	tab,
	collectionsOn,
	hasAbout,
	hasSettings,
}: {
	user: UserDto
	tab: 'topics' | 'notes' | 'collections' | 'about' | 'settings'
	collectionsOn: boolean
	hasAbout: boolean
	hasSettings: boolean
}) {
	const { t } = useLingui()
	const items = [
		{ id: 'topics', label: t({ message: '主题', context: 'thread' }), to: `/u/${user.handle}` },
		{
			id: 'notes',
			label: t({ message: '动态', context: 'tab: notes' }),
			to: `/u/${user.handle}?tab=notes`,
		},
		...(collectionsOn
			? [
					{
						id: 'collections' as const,
						label: t`收藏夹`,
						to: `/u/${user.handle}?tab=collections`,
					},
				]
			: []),
		...(hasAbout
			? [
					{
						id: 'about' as const,
						label: t`档案`,
						to: `/u/${user.handle}?tab=about`,
					},
				]
			: []),
		...(hasSettings
			? [
					{
						id: 'settings' as const,
						label: t`设置`,
						to: `/u/${user.handle}?tab=settings`,
					},
				]
			: []),
	] as const
	const navRef = useRef<HTMLElement>(null)
	useEffect(() => {
		navRef.current
			?.querySelector<HTMLElement>(`[data-tab-id="${tab}"]`)
			?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
	}, [tab])
	return (
		<nav
			ref={navRef}
			aria-label={t`发布的内容`}
			data-list-tabs
			className="mb-2 flex items-center gap-4 overflow-x-auto [scrollbar-width:none]"
		>
			{items.map((item) => (
				<StageLink
					key={item.id}
					to={item.to}
					replace
					data-tab-id={item.id}
					aria-current={item.id === tab ? 'page' : undefined}
					className={`h-control relative inline-flex shrink-0 items-center text-ui transition-colors ${
						item.id === tab ? 'text-ink-strong font-bold' : 'text-ink-weak hover:text-ink-strong'
					}`}
				>
					{item.label}
					{item.id === tab && <TabIndicator name="profile-tab" />}
				</StageLink>
			))}
		</nav>
	)
}

function UserThreads({
	threads,
	categories,
	activeId,
	detail,
}: {
	threads: Route.ComponentProps['loaderData']['threads']
	categories: readonly CategoryDto[] | undefined
	activeId: string | undefined
	detail: (threadId: string) => string
}) {
	const { t } = useLingui()
	return (
		<>
			{threads.items.length === 0 ? (
				<EmptyState
					icon={MessagesSquare}
					title={threads.total === 0 ? t`暂无内容` : t`本页无内容`}
				/>
			) : (
				<Panel as="ul" className="divide-line divide-y">
					{threads.items.map((thread) =>
						thread.kind === 'note' ? (
							<NoteCard
								key={thread.id}
								thread={thread}
								href={detail(thread.ref)}
								isActive={thread.ref === activeId || thread.id === activeId}
								showAuthor={false}
							/>
						) : (
							<ThreadRow
								key={thread.id}
								thread={thread}
								href={detail(thread.ref)}
								isActive={thread.ref === activeId || thread.id === activeId}
								category={categories?.find((category) => category.id === thread.categoryId)}
								showAuthor={false}
							/>
						),
					)}
				</Panel>
			)}
			<Pager
				page={threads.page}
				pageSize={threads.pageSize}
				total={threads.total}
				paramName={LIST_PAGE_PARAM}
			/>
		</>
	)
}

function RenameUser({
	name,
	userHandle,
	max,
	handleMax,
	error,
	onCancel,
}: {
	name: string
	userHandle: string
	max: number | undefined
	handleMax: number | undefined
	error: string | undefined
	onCancel: () => void
}) {
	const { t } = useLingui()
	const submitting = useNavigation().state === 'submitting'
	const openThread = useParams().id
	return (
		<Form method="post" className="flex flex-col gap-3">
			{openThread !== undefined && <input type="hidden" name="openThread" value={openThread} />}
			<FormError message={error} />
			<div className="grid gap-3 sm:grid-cols-2">
				<TextInputField
					name="displayName"
					label={t`昵称`}
					required
					maxLength={max}
					defaultValue={name}
					autoFocus
				/>
				<TextInputField
					name="handle"
					label={t`用户名`}
					required
					maxLength={handleMax}
					defaultValue={userHandle}
				/>
			</div>
			<div className="flex justify-end gap-2">
				<Button tone="ghost" onPress={onCancel}>
					<Trans>取消</Trans>
				</Button>
				<Button tone="primary" type="submit" isPending={submitting}>
					<Trans>保存资料</Trans>
				</Button>
			</div>
		</Form>
	)
}
