import { useFormatForDisplay } from '@tanstack/react-hotkeys'
import { ChevronUp, Maximize2, Minimize2, Minus, PenSquare, X } from 'lucide-react'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useFetcher, useRouteLoaderData } from 'react-router'
import { useLingui } from '@lingui/react/macro'

import { droppedLink, toggledSize, type DockSize } from '../../lib/dock'
import { broadcastDraftClear, isDraftsAvailable } from '../../lib/drafts'
import { useStageNavigate } from '../stage/stage'
import type { loader as rootLoader } from '../../root'
import type { InsertAttachment } from '../../slots/slots'
import { Composer } from '../composer/composer'
import { Button, IconButton, FormError, MetaList, ConfirmDialog } from '@pluxum/ui'

/** The reply the dock is writing: to which thread, and the route that takes the post. */
type DockTarget = Readonly<{ threadId: string; title: string; action: string }>

type DockState = Readonly<{ target: DockTarget; size: DockSize; serial: number }>

/** How other parts of the page open the dock. */
type DockControl = Readonly<{
	/** Starts a reply. `action` is the thread route's own path (with its query) that takes the post. */
	openReply: (target: { threadId: string; title: string; action: string }) => void
	/** Whether a draft is on screen. */
	isOpen: boolean
}>

const DockContext = createContext<DockControl>({
	openReply: () => {},
	isOpen: false,
})

export function useDock(): DockControl {
	return useContext(DockContext)
}

/**
 * The non-modal reply drawer: it floats at the bottom right, never covers the page with a
 * backdrop and never changes the route, so the visitor reads other threads (or drags one in to
 * quote it) while replying. It keeps its draft when minimised or when the page underneath moves.
 * A new thread is written on its own page (`/c/:slug/new`), not here.
 */
export function DockProvider({ children }: { children: React.ReactNode }) {
	const { t } = useLingui()
	const [state, setState] = useState<DockState | null>(null)
	const [pendingSwitch, setPendingSwitch] = useState<DockTarget | null>(null)
	const draftTextRef = useRef('')

	const openReply = useCallback((target: DockTarget) => {
		setState((current) => {
			if (current === null) {
				draftTextRef.current = ''
				return { target, size: 'half', serial: 1 }
			}
			if (current.target.threadId === target.threadId) {
				return { ...current, size: current.size === 'min' ? 'half' : current.size }
			}
			if (!isDraftsAvailable() && draftTextRef.current.trim() !== '') {
				setPendingSwitch(target)
				return current
			}
			draftTextRef.current = ''
			return { target, size: 'half', serial: current.serial + 1 }
		})
	}, [])
	const control = useMemo<DockControl>(
		() => ({ openReply, isOpen: state !== null }),
		[openReply, state],
	)
	const nextTargetTitle = pendingSwitch?.title ?? ''
	return (
		<DockContext.Provider value={control}>
			{children}
			{state !== null && (
				<Dock
					// A different target is a different draft: start it fresh.
					key={state.serial}
					target={state.target}
					size={state.size}
					onDraftChange={(text) => {
						draftTextRef.current = text
					}}
					onSize={(size) => setState((current) => (current === null ? null : { ...current, size }))}
					onClose={() => {
						draftTextRef.current = ''
						setState(null)
					}}
				/>
			)}
			<ConfirmDialog
				isOpen={pendingSwitch !== null}
				onOpenChange={(open) => {
					if (!open) setPendingSwitch(null)
				}}
				title={t`放弃当前回复并切换到「${nextTargetTitle}」？`}
				body={t`草稿同步当前不可用，切换回复目标将丢弃未发送的内容。`}
				confirmLabel={t`放弃并切换`}
				onConfirm={() => {
					if (pendingSwitch === null) return
					const nextTarget = pendingSwitch
					setPendingSwitch(null)
					draftTextRef.current = ''
					setState((current) => ({
						target: nextTarget,
						size: 'half',
						serial: (current?.serial ?? 0) + 1,
					}))
				}}
			/>
		</DockContext.Provider>
	)
}

const SIZE_CLASS: Record<DockSize, string> = {
	min: 'h-10 w-[min(360px,calc(100vw-2rem))]',
	half: 'h-[min(600px,calc(100dvh-5rem))] w-[min(520px,calc(100vw-2rem))]',
	full: 'h-[calc(100dvh-5rem)] w-[min(960px,calc(100vw-2rem))]',
}

type DockActionData =
	| Readonly<{ ok: true; redirectTo: string; error?: undefined }>
	| Readonly<{ ok?: false; error: string }>

function Dock({
	target,
	size,
	onDraftChange,
	onSize,
	onClose,
}: {
	target: DockTarget
	size: DockSize
	onDraftChange: (text: string) => void
	onSize: (size: DockSize) => void
	onClose: () => void
}) {
	const { t } = useLingui()
	const navigate = useStageNavigate()
	// ⌘ Enter on Apple platforms, Ctrl+Enter elsewhere.
	const sendKeys = useFormatForDisplay()('Mod+Enter')
	const root = useRouteLoaderData<typeof rootLoader>('root')
	const limits = root?.meta?.limits
	const fetcher = useFetcher<DockActionData>()
	const [dragging, setDragging] = useState(false)
	const [closing, setClosing] = useState(false)
	const [wasBusy, setWasBusy] = useState(false)
	const [unexpectedFailure, setUnexpectedFailure] = useState<string | undefined>(undefined)
	const [confirmDiscard, setConfirmDiscard] = useState(false)
	const [hasLocalText, setHasLocalText] = useState(false)
	const [pendingDest, setPendingDest] = useState<string | null>(null)
	const insertRef = useRef<InsertAttachment | null>(null)
	const closedRef = useRef(false)
	const busy = fetcher.state !== 'idle'
	const error = fetcher.state === 'idle' ? (fetcher.data?.error ?? unexpectedFailure) : undefined

	const finishClose = useCallback(() => {
		if (closedRef.current) return
		closedRef.current = true
		onClose()
		if (pendingDest !== null) void navigate(pendingDest)
	}, [navigate, onClose, pendingDest])

	const requestClose = () => {
		if (!isDraftsAvailable() && hasLocalText) {
			setConfirmDiscard(true)
			return
		}
		setClosing(true)
	}

	useEffect(() => {
		if (!closing) return undefined
		const timer = window.setTimeout(finishClose, 220)
		return () => window.clearTimeout(timer)
	}, [closing, finishClose])

	if (busy && !wasBusy) {
		setWasBusy(true)
		if (unexpectedFailure !== undefined) setUnexpectedFailure(undefined)
	} else if (!busy && wasBusy) {
		setWasBusy(false)
		if (fetcher.data?.ok === true) {
			broadcastDraftClear(`reply:${target.threadId}`)
			// Finish the dock slide-down before starting the stage view transition so neither freezes.
			setPendingDest(fetcher.data.redirectTo)
			setClosing(true)
		} else if (fetcher.data?.error === undefined) {
			// Network or 5xx failure returned no structured error payload: keep draft open and report.
			setUnexpectedFailure(t`发送失败，网络异常或服务器未响应，请重试。`)
		}
	}

	const replyTo = target.title

	return (
		<>
			<aside
				aria-label={t`创作抽屉`}
				onAnimationEnd={(event) => {
					if (closing && event.target === event.currentTarget) finishClose()
				}}
				className={`stage-dock border-line bg-panel shadow-overlay fixed right-4 bottom-0 z-40 flex flex-col overflow-hidden rounded-t-[2px] border border-b-0 transition-[width,height] duration-250 ease-[var(--stage-ease)] max-sm:right-0 max-sm:left-0 max-sm:w-auto ${
					closing ? 'animate-dock-out pointer-events-none' : 'animate-dock-in'
				} ${SIZE_CLASS[size]} ${dragging ? 'outline-accent outline-2 -outline-offset-2' : ''}`}
				onDragOver={(event) => {
					if (size === 'min') return
					if (
						event.dataTransfer.types.includes('text/uri-list') ||
						event.dataTransfer.types.includes('text/plain')
					) {
						event.preventDefault()
						setDragging(true)
					}
				}}
				onDragLeave={(event) => {
					const next = event.relatedTarget
					if (!(next instanceof Node) || !event.currentTarget.contains(next)) setDragging(false)
				}}
				onDrop={(event) => {
					setDragging(false)
					const link = droppedLink(
						{
							uriList: event.dataTransfer.getData('text/uri-list'),
							plain: event.dataTransfer.getData('text/plain'),
							html: event.dataTransfer.getData('text/html'),
						},
						window.location.origin,
					)
					if (link === null) return
					event.preventDefault()
					insertRef.current?.({ kind: 'link', ...link })
				}}
			>
				<header className="border-line-soft flex h-10 shrink-0 items-center gap-1 border-b pr-1 pl-3">
					<PenSquare aria-hidden size={14} className="text-ink-weak shrink-0" />
					<button
						type="button"
						className="text-ink-strong min-w-0 flex-1 cursor-pointer text-left font-bold"
						onClick={() => onSize(size === 'min' ? 'half' : 'min')}
						aria-expanded={size !== 'min'}
					>
						<MetaList as="span">
							<span className="shrink-0">{t`回复`}</span>
							<span className="text-ink-faint min-w-0 truncate font-normal">{replyTo}</span>
						</MetaList>
					</button>
					<IconButton
						label={size === 'min' ? t`展开` : t`最小化`}
						size="sm"
						onPress={() => onSize(size === 'min' ? 'half' : 'min')}
					>
						{size === 'min' ? <ChevronUp aria-hidden /> : <Minus aria-hidden />}
					</IconButton>
					<IconButton
						label={size === 'full' ? t`半屏` : t`全屏`}
						size="sm"
						className="max-sm:hidden"
						onPress={() => onSize(toggledSize(size))}
					>
						{size === 'full' ? <Minimize2 aria-hidden /> : <Maximize2 aria-hidden />}
					</IconButton>
					<IconButton label={t`关闭`} size="sm" onPress={requestClose}>
						<X aria-hidden />
					</IconButton>
				</header>
				{/* Kept mounted and faded while minimised, so height glides smoothly and the draft stays in the editor. */}
				<fetcher.Form
					method="post"
					action={target.action}
					inert={size === 'min'}
					className={`flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 transition-opacity duration-150 ${
						size === 'min' ? 'pointer-events-none opacity-0' : 'opacity-100'
					}`}
				>
					<input type="hidden" name="intent" value="reply" />
					<input type="hidden" name="source" value="dock" />
					<FormError message={error} />
					<Composer
						label={t`回复内容`}
						hideLabel
						required
						maxLength={limits?.postBodyMax}
						rows={size === 'full' ? 18 : 8}
						autoFocus
						insertRef={insertRef}
						fill
						busy={busy}
						draftKey={`reply:${target.threadId}`}
						onValueChange={(next) => {
							onDraftChange(next)
							setHasLocalText(next.trim() !== '')
						}}
					/>
					<div className="flex shrink-0 items-center justify-between gap-2">
						<span className="text-ink-weak text-meta max-sm:hidden">{t`${sendKeys} 回复`}</span>
						<Button tone="primary" type="submit" isPending={busy} className="ml-auto">
							{t({ message: '回复', context: 'verb' })}
						</Button>
					</div>
				</fetcher.Form>
			</aside>
			<ConfirmDialog
				isOpen={confirmDiscard}
				onOpenChange={setConfirmDiscard}
				title={t`放弃未发送的回复？`}
				body={t`草稿同步当前不可用，关闭回复抽屉后已输入内容将丢失。`}
				confirmLabel={t`丢弃并关闭`}
				onConfirm={() => setClosing(true)}
			/>
		</>
	)
}
