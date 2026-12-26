import type { I18n, MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import {
	pickLocalizedFields,
	pickLocalizedString,
	type MetaDto,
	type PaletteCommandDto,
	type SearchHitDto,
	type SearchPageDto,
	type ViewerCategoryDto,
} from '@pluxum/domain'
import {
	CornerDownLeft,
	FilePlus2,
	Keyboard,
	Hash,
	LayoutGrid,
	LogIn,
	MessageSquare,
	Palette as PaletteIcon,
	Search,
	type LucideIcon,
} from 'lucide-react'
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useState,
} from 'react'
import { Dialog, Modal, ModalOverlay } from 'react-aria-components'
import { useAppHotkeys, useHotkey } from '@tanstack/react-hotkeys'
import { useDebouncedValue } from '@tanstack/react-pacer'
import { useRouteLoaderData } from 'react-router'
import { useLingui } from '@lingui/react/macro'

import type { loader as rootLoader } from '../../root'
import { parsePaletteQuery, rank } from '../../lib/palette'
import { THEMES } from '../../lib/theme'
import { useStageNavigate } from '../stage/stage'
import { chooseTheme } from '../shell/theme-picker'
import { withThemeReveal } from '../../lib/view-transition'
import { isHttpHref } from '../../lib/footer'
import { loginHref } from '../../lib/login'
import { appHotkeys, type HotkeyId } from '../../lib/hotkeys'
import { KeyboardScope, MetaList } from '@pluxum/ui'
import { availableHotkeys, HotkeyKeys, openShortcutSheet } from '../shell/shortcut-sheet'

/** What opens the palette from elsewhere in the page (the top bar's search field, shortcuts). */
type PaletteControl = Readonly<{ open: (initial?: string) => void }>

const PaletteContext = createContext<PaletteControl>({ open: () => {} })

export function usePalette(): PaletteControl {
	return useContext(PaletteContext)
}

type Item = Readonly<{
	id: string
	section: string
	label: string
	hint?: ReactNode
	keywords?: readonly string[]
	icon: LucideIcon
	/** The shortcut that does the same, shown beside the entry. */
	hotkey?: HotkeyId
	run: () => void
}>

type Loaded = Readonly<{
	categories: readonly ViewerCategoryDto[]
	commands: readonly PaletteCommandDto[]
}>

/** Keeps the highlighted entry in view as the arrow keys move it. */
function scrollNearest(element: HTMLElement | null) {
	element?.scrollIntoView({ block: 'nearest' })
}

const SEARCH_DEBOUNCE_MS = 180
const SEARCH_HITS = 6

const BUILT_IN_COMMAND_LABELS: Readonly<Record<string, MessageDescriptor>> = {
	'forum-moderation.queue': msg`审核队列`,
	'forum-search.page': msg`搜索`,
	'forum-notifications.inbox': msg`通知`,
}

const BUILT_IN_COMMAND_GROUPS: Readonly<Record<string, MessageDescriptor>> = {
	前往: msg`前往`,
}

function localizePaletteCommand(
	i18n: I18n,
	command: PaletteCommandDto,
): Readonly<{ label: string; group: string; extraKeywords: string[] }> {
	const labelOverride = pickLocalizedString(command.labelI18n, i18n.locale, command.label)
	const builtInLabel = BUILT_IN_COMMAND_LABELS[command.id]
	const label =
		labelOverride !== undefined && labelOverride !== command.label
			? labelOverride
			: builtInLabel !== undefined
				? i18n._(builtInLabel)
				: Object.hasOwn(i18n.messages, command.label)
					? i18n._(command.label)
					: command.label

	const groupOverride = pickLocalizedString(command.groupI18n, i18n.locale, command.group)
	const builtInGroup = BUILT_IN_COMMAND_GROUPS[command.group]
	const group =
		groupOverride !== undefined && groupOverride !== command.group
			? groupOverride
			: builtInGroup !== undefined
				? i18n._(builtInGroup)
				: Object.hasOwn(i18n.messages, command.group)
					? i18n._(command.group)
					: command.group

	const extraKeywords = label === command.label ? [] : [command.label]
	return { label, group, extraKeywords }
}

/** Fetches JSON from the forum API; null when it fails, so the palette just shows less. */
async function getJson<T>(path: string, signal: AbortSignal): Promise<T | null> {
	try {
		const response = await fetch(`/api/forum${path}`, { signal })
		if (!response.ok) return null
		const body: T = await response.json()
		return body
	} catch {
		return null
	}
}

/**
 * The global command centre: Ctrl/Cmd+K or `/` opens it. Plain text finds threads (full-text
 * search), categories and commands; `>` lists commands only (the built-in ones and those running
 * plugins offer through `registerPaletteCommands`, read fresh each time it opens, so a stopped
 * plugin's commands are gone); `#` lists categories. Enter runs the highlighted entry.
 */
export function PaletteProvider({ children }: { children: React.ReactNode }) {
	const [isOpen, setIsOpen] = useState(false)
	const [openSession, setOpenSession] = useState<{ token: number; initial: string }>({
		token: 0,
		initial: '',
	})
	const open = useCallback((text = '') => {
		setOpenSession((prev) => ({ token: prev.token + 1, initial: text }))
		setIsOpen(true)
	}, [])
	useHotkey(appHotkeys['palette.open'], () => open())
	useHotkey(appHotkeys['palette.slash'], () => open())
	const control = useMemo<PaletteControl>(() => ({ open }), [open])
	return (
		<PaletteContext.Provider value={control}>
			{children}
			<CommandPalette
				isOpen={isOpen}
				openToken={openSession.token}
				initial={openSession.initial}
				onClose={() => setIsOpen(false)}
			/>
		</PaletteContext.Provider>
	)
}

function CommandPalette({
	isOpen,
	openToken,
	initial,
	onClose,
}: {
	isOpen: boolean
	openToken: number
	initial: string
	onClose: () => void
}) {
	const { t, i18n } = useLingui()
	const meta: MetaDto | null | undefined = useRouteLoaderData<typeof rootLoader>('root')?.meta
	const navigate = useStageNavigate()
	const [trackedToken, setTrackedToken] = useState(openToken)
	const [query, setQuery] = useState(initial)
	const [activeId, setActiveId] = useState<string | null>(null)
	const [loaded, setLoaded] = useState<Loaded | null>(null)
	const [loadStatus, setLoadStatus] = useState<'idle' | 'loading' | 'ready' | 'failed'>(
		isOpen ? 'loading' : 'idle',
	)
	const [hitState, setHitState] = useState<
		Readonly<{ query: string; items: readonly SearchHitDto[]; failed: boolean }>
	>({ query: '', items: [], failed: false })
	if (isOpen && trackedToken !== openToken) {
		setTrackedToken(openToken)
		setQuery(initial)
		setActiveId(null)
		setLoadStatus('loading')
		setHitState({ query: '', items: [], failed: false })
	}
	const parsed = parsePaletteQuery(query)
	const effective = useAppHotkeys()
	const shortcuts = new Set(availableHotkeys(meta))

	// The categories and the plugins' commands, read when the palette opens.
	useEffect(() => {
		if (!isOpen || loadStatus !== 'loading') return undefined
		const controller = new AbortController()
		const load = async () => {
			const [categories, commands] = await Promise.all([
				getJson<{ items: ViewerCategoryDto[] }>('/categories', controller.signal),
				getJson<PaletteCommandDto[]>('/palette', controller.signal),
			])
			if (!controller.signal.aborted) {
				if (categories === null && commands === null) {
					setLoadStatus('failed')
				} else {
					setLoadStatus('ready')
					setLoaded({ categories: categories?.items ?? [], commands: commands ?? [] })
				}
			}
		}
		void load()
		return () => controller.abort()
	}, [isOpen, loadStatus])

	// Threads: full-text search once the viewer pauses typing, when a search plugin runs.
	const searchAvailable = meta?.search.available === true
	const searchText = isOpen && parsed.mode === 'all' ? parsed.text : ''
	const searching = searchAvailable && searchText.length >= 2
	const [settledText] = useDebouncedValue(searchText, { wait: SEARCH_DEBOUNCE_MS })
	const fetchHits = isOpen && searchAvailable && settledText.length >= 2
	useEffect(() => {
		if (!fetchHits) return undefined
		const controller = new AbortController()
		const search = async () => {
			const page = await getJson<SearchPageDto>(
				`/search?q=${encodeURIComponent(settledText)}&pageSize=${SEARCH_HITS * 2}`,
				controller.signal,
			)
			if (controller.signal.aborted) return
			if (page === null) {
				setHitState({ query: settledText, items: [], failed: true })
				return
			}
			const seen = new Set<string>()
			setHitState({
				query: settledText,
				items: page.items
					.filter((hit) => !seen.has(hit.threadId) && seen.add(hit.threadId))
					.slice(0, SEARCH_HITS),
				failed: false,
			})
		}
		void search()
		return () => controller.abort()
	}, [fetchHits, settledText])
	const hits = searching && hitState.query === settledText ? hitState.items : []
	const waitingForSearch =
		searching && (hitState.query !== settledText || settledText !== searchText)
	const tooShortToSearch = searchAvailable && parsed.mode === 'all' && parsed.text.length === 1
	const searchFallbackItem: Item | null =
		searchAvailable && parsed.mode === 'all' && parsed.text.length >= 1
			? {
					id: 'search.full',
					section: t`搜索`,
					label: t`在搜索页中查找“${parsed.text}”`,
					icon: Search,
					run: () => go(`/search?q=${encodeURIComponent(parsed.text)}`),
				}
			: null

	const go = useCallback(
		(href: string, external = false) => {
			onClose()
			if (external) {
				if (isHttpHref(href)) window.open(href, '_blank', 'noopener,noreferrer')
				else window.location.assign(href)
			} else void navigate(href)
		},
		[navigate, onClose],
	)

	// Not memoized: the labels depend on the language, and ranking this few items per keystroke is cheap.
	const sections = (() => {
		const categories = (loaded?.categories ?? []).map((category) => ({
			...category,
			displayName: pickLocalizedFields(
				{ name: category.name, description: category.description },
				category.i18n,
				i18n.locale,
			).name,
		}))
		const categoryName = new Map(categories.map((category) => [category.id, category.displayName]))
		const signedIn = meta?.viewer.user != null
		const goTitle = t`前往`
		const categoryTitle = t`版块`
		const threadTitle = t({ message: '主题', context: 'thread' })
		const commandTitle = t`命令`
		const commands: Item[] = [
			{
				id: 'home',
				section: goTitle,
				label: t`概览`,
				keywords: ['首页', 'home'],
				icon: LayoutGrid,
				hotkey: 'go.home',
				run: () => go('/'),
			},
			{
				id: 'shortcuts',
				section: goTitle,
				label: t`快捷键`,
				keywords: ['shortcuts', 'keyboard', 'hotkeys', '键盘'],
				icon: Keyboard,
				hotkey: 'help.open',
				run: () => {
					onClose()
					openShortcutSheet()
				},
			},
			...(loaded?.commands ?? []).map((command): Item => {
				const localized = localizePaletteCommand(i18n, command)
				return {
					id: command.id,
					section: localized.group,
					label: localized.label,
					keywords: [...command.keywords, ...localized.extraKeywords],
					icon: command.external ? CornerDownLeft : LayoutGrid,
					run: () => go(command.href, command.external),
				}
			}),
			...(signedIn
				? // The stream takes notes, written in the note box, not topics.
					categories
						.filter((category) => category.kind === 'board' && category.can.createThread)
						.map((category): Item => {
							const name = category.displayName
							return {
								id: `new.${category.id}`,
								section: t`发布`,
								label: t`发布新主题`,
								hint: name,
								keywords: ['新主题', '发帖', 'new thread', category.name, category.displayName],
								icon: FilePlus2,
								run: () => {
									onClose()
									void navigate(`/c/${category.slug}/new`)
								},
							}
						})
				: meta?.auth.loginAvailable === true
					? [
							{
								id: 'login',
								section: t`账号`,
								label: t`登录`,
								keywords: ['sign in'],
								icon: LogIn,
								run: () => {
									window.location.assign(
										loginHref(meta?.auth, window.location.pathname + window.location.search),
									)
								},
							} satisfies Item,
						]
					: []),
			...THEMES.map((theme): Item => {
				const themeName = theme.label
				return {
					id: `theme.${theme.id}`,
					section: t`切换主题`,
					label: themeName,
					// Search aliases: both languages find the command whatever the interface language.
					keywords: [
						'切换主题',
						'主题',
						'theme',
						theme.dark ? '暗色' : '亮色',
						theme.dark ? 'dark' : 'light',
					],
					icon: PaletteIcon,
					run: () => {
						onClose()
						withThemeReveal(() => chooseTheme(theme.id), {
							x: window.innerWidth / 2,
							y: window.innerHeight / 2,
						})
					},
				}
			}),
		]
		const categoryItems: Item[] = categories.map((category) => {
			const threadCount = category.threadCount
			return {
				id: `cat.${category.id}`,
				section: categoryTitle,
				label: category.displayName,
				hint: t`${threadCount} 主题`,
				keywords: [category.slug, category.name],
				icon: Hash,
				run: () => go(`/c/${category.slug}`),
			}
		})
		const threadItems: Item[] = (searching ? hits : []).map((hit) => {
			const hitAuthor = hit.author.displayName
			const cat = categoryName.get(hit.categoryId)
			const floorHint = !hit.opening && hit.postNumber > 1 ? `#${hit.postNumber}` : undefined
			const hint =
				cat !== undefined && floorHint !== undefined ? (
					<MetaList as="span">
						<span>{cat}</span>
						<span>{floorHint}</span>
					</MetaList>
				) : (
					(cat ?? floorHint)
				)
			const href =
				hit.opening || hit.postNumber <= 1
					? `/t/${hit.threadRef}`
					: `/t/${hit.threadRef}/${hit.postNumber}`
			return {
				id: `hit.${hit.postId}`,
				section: threadTitle,
				label: hit.title === '' ? t`${hitAuthor} 的动态` : hit.title,
				hint,
				icon: MessageSquare,
				run: () => go(href),
			}
		})
		const matching = (items: Item[], limit: number) =>
			rank(items, parsed.text, (item) => item).slice(0, limit)
		const result: Array<{ title: string; items: Item[] }> = []
		if (parsed.mode === 'commands') {
			result.push({ title: commandTitle, items: matching(commands, 40) })
		} else if (parsed.mode === 'categories') {
			result.push({ title: categoryTitle, items: matching(categoryItems, 40) })
		} else if (parsed.text === '') {
			result.push({ title: goTitle, items: commands.filter((item) => item.section === goTitle) })
			result.push({ title: categoryTitle, items: categoryItems })
		} else {
			// Typed text: commands that match the line itself, then categories, then threads.
			result.push({ title: commandTitle, items: matching(commands, 5) })
			result.push({ title: categoryTitle, items: matching(categoryItems, 4) })
			result.push({ title: threadTitle, items: threadItems })
			if (searchFallbackItem !== null) {
				result.push({ title: t`搜索`, items: [searchFallbackItem] })
			}
		}
		return result.filter((section) => section.items.length > 0)
	})()

	const flat = sections.flatMap((section) => section.items)
	const matchedIndex = activeId === null ? -1 : flat.findIndex((item) => item.id === activeId)
	const activeIndex = matchedIndex >= 0 ? matchedIndex : 0
	const resolvedActiveId = flat[activeIndex]?.id ?? null
	if (resolvedActiveId !== activeId) {
		setActiveId(resolvedActiveId)
	}

	const onKeyDown = (event: React.KeyboardEvent) => {
		if (event.key === 'ArrowDown') {
			event.preventDefault()
			const next = flat.length === 0 ? null : flat[(activeIndex + 1) % flat.length]
			if (next) setActiveId(next.id)
		} else if (event.key === 'ArrowUp') {
			event.preventDefault()
			const prev = flat.length === 0 ? null : flat[(activeIndex - 1 + flat.length) % flat.length]
			if (prev) setActiveId(prev.id)
		} else if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
			event.preventDefault()
			flat[activeIndex]?.run()
		}
	}

	return (
		<ModalOverlay
			isOpen={isOpen}
			onOpenChange={(open) => !open && onClose()}
			isDismissable
			className="palette-overlay bg-scrim fixed inset-0 z-50 flex items-start justify-center px-4 pt-[10vh]"
		>
			<Modal className="palette-modal w-full max-w-[640px] outline-none">
				<Dialog
					aria-label={t`命令面板`}
					className="border-line bg-panel shadow-overlay flex max-h-[70dvh] flex-col overflow-hidden rounded-[2px] border outline-none"
				>
					<KeyboardScope>
						{isOpen && <ToggleClosed onClose={onClose} />}
						<div className="border-line-soft flex items-center gap-2.5 border-b px-3.5">
							<Search aria-hidden size={16} className="text-ink-weak shrink-0" />
							<input
								autoFocus
								role="combobox"
								aria-expanded
								aria-controls="palette-list"
								aria-activedescendant={
									resolvedActiveId === null ? undefined : `palette-${resolvedActiveId}`
								}
								aria-label={t`搜索主题、版块或输入命令`}
								value={query}
								onChange={(event) => {
									setQuery(event.target.value)
									setActiveId(null)
								}}
								onKeyDown={onKeyDown}
								placeholder={t`搜索主题，> 命令，# 版块`}
								className="text-ink-strong placeholder:text-ink-weak/60 h-12 min-w-0 flex-1 bg-transparent text-heading outline-none"
							/>
							<kbd className="border-line text-ink-weak hidden h-5 items-center rounded-[2px] border px-1.5 font-mono text-micro sm:inline-flex">
								Esc
							</kbd>
						</div>
						<div id="palette-list" role="listbox" className="min-h-0 flex-1 overflow-y-auto py-1.5">
							{flat.length === 0 ? (
								loadStatus === 'failed' && loaded === null ? (
									<div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
										<p className="text-danger text-ui">{t`菜单数据加载失败`}</p>
										<button
											type="button"
											onClick={() => setLoadStatus('loading')}
											className="button button--secondary button--sm"
										>
											{t`重试`}
										</button>
									</div>
								) : (
									<p className="text-ink-weak px-4 py-8 text-center">
										{loaded === null
											? t`加载中…`
											: waitingForSearch
												? t`搜索帖子中…`
												: searching && hitState.failed
													? t`帖子搜索暂不可用`
													: t`无匹配结果`}
									</p>
								)
							) : (
								<>
									{sections.map((section) => (
										<div key={section.title} role="group" aria-label={section.title}>
											<p className="section-label px-4 pt-2 pb-1">{section.title}</p>
											{section.items.map((item) => {
												const isActive = item.id === resolvedActiveId
												return (
													<div
														key={item.id}
														id={`palette-${item.id}`}
														role="option"
														aria-selected={isActive}
														data-active={isActive}
														ref={isActive ? scrollNearest : undefined}
														onMouseMove={() => setActiveId(item.id)}
														onClick={item.run}
														className={`mx-1.5 flex cursor-pointer items-center gap-3 rounded-[2px] border-l-2 px-2.5 py-2 ${
															isActive
																? 'border-l-accent bg-selected text-ink-strong'
																: 'text-ink border-l-transparent'
														}`}
													>
														<item.icon aria-hidden size={14} className="text-ink-weak shrink-0" />
														<span className="min-w-0 flex-1 truncate">{item.label}</span>
														{item.hint !== undefined && (
															<span className="text-ink-weak shrink-0 text-meta">{item.hint}</span>
														)}
														{item.hotkey !== undefined && shortcuts.has(item.hotkey) && (
															<HotkeyKeys
																hotkey={effective[item.hotkey].hotkey}
																className="max-sm:hidden"
															/>
														)}
													</div>
												)
											})}
										</div>
									))}
									{tooShortToSearch && (
										<p role="status" className="text-ink-weak px-4 py-2 text-meta">
											{t`即时搜索至少需要 2 个字符，回车可前往完整搜索页。`}
										</p>
									)}
									{waitingForSearch && (
										<p role="status" className="text-ink-weak px-4 py-2 text-meta">
											{t`正在搜索帖子…`}
										</p>
									)}
								</>
							)}
						</div>
						<div className="border-line-soft text-ink-weak flex items-center gap-4 border-t px-3.5 py-2 text-meta max-sm:hidden">
							<span>↑↓ {t`选择`}</span>
							<span>↵ {t`执行`}</span>
							<span className="ml-auto">
								<span className="text-ink">&gt;</span> {t`命令`}{' '}
								<span className="text-ink ml-2">#</span> {t`版块`}
							</span>
						</div>
					</KeyboardScope>
				</Dialog>
			</Modal>
		</ModalOverlay>
	)
}

/** Ctrl/⌘+K again closes the palette (the page's shortcut sleeps while the palette is open). */
function ToggleClosed({ onClose }: { onClose: () => void }) {
	useHotkey(appHotkeys['palette.open'], onClose)
	return null
}
