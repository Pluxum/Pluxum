import { Modal } from '@heroui/react'
import { ChevronLeft, ChevronRight, Download, X, ZoomIn, ZoomOut } from 'lucide-react'
import { useHotkey } from '@tanstack/react-hotkeys'
import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react'
import { useLingui } from '@lingui/react/macro'

import { Button, IconButton } from './button.tsx'
import { KeyboardScope } from './keyboard-scope.tsx'
import { useBackToClose } from './navigation-guard.tsx'

export type LightboxImage = Readonly<{ src: string; alt: string }>

type Open = (images: readonly LightboxImage[], index: number) => void

const LightboxContext = createContext<Open | null>(null)

/**
 * Opens images in a viewer over the page instead of leaving it. Without the provider (or before
 * hydration) callers get null and the plain link to the file still works.
 */
export function useLightbox(): Open | null {
	return useContext(LightboxContext)
}

function isHiddenInCollapsed(image: HTMLImageElement): boolean {
	if (image.closest('span.spoiler:not([data-revealed])') !== null) return true
	const closedDetails = image.closest('details:not([open])')
	return closedDetails !== null && image.closest('summary')?.parentElement !== closedDetails
}

/**
 * The images a click inside `container` should open: every forum image in the post bodies and
 * attachment strips within it, in page order, starting at the clicked one. Null when the click
 * was not a plain left click on such an image (a middle or modified click keeps the browser's
 * own behaviour, a new tab).
 */
export function imagesForClick(
	event: React.MouseEvent<HTMLElement>,
	container: HTMLElement,
): { images: LightboxImage[]; index: number } | null {
	if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
		return null
	}
	const target = event.target
	if (
		!(target instanceof HTMLImageElement) ||
		!target.matches(VIEWABLE) ||
		isHiddenInCollapsed(target)
	) {
		return null
	}
	const all = [...container.querySelectorAll<HTMLImageElement>(VIEWABLE)].filter(
		(image) => !isHiddenInCollapsed(image),
	)
	return {
		images: all.map((image) => ({ src: image.currentSrc || image.src, alt: image.alt })),
		index: Math.max(0, all.indexOf(target)),
	}
}

/** Images a post shows that the viewer opens: in rendered bodies (not the editor) and attachment strips. */
const VIEWABLE = '.post-body:not(.composer-editor) img, [data-lightbox] img'

type ViewerState = Readonly<{
	open: boolean
	images: readonly LightboxImage[]
	index: number
}>

export function LightboxProvider({ children }: { children: React.ReactNode }) {
	const [state, setState] = useState<ViewerState | null>(null)
	const open = useCallback<Open>((images, index) => {
		if (images.length > 0) setState({ open: true, images, index })
	}, [])
	const close = useCallback(() => {
		setState((cur) => (cur === null || !cur.open ? cur : { ...cur, open: false }))
	}, [])
	const step = useCallback((by: number) => {
		setState((cur) => {
			if (cur === null || !cur.open || cur.images.length <= 1) return cur
			const count = cur.images.length
			return { ...cur, index: (cur.index + by + count) % count }
		})
	}, [])
	const value = useMemo(() => open, [open])
	return (
		<LightboxContext.Provider value={value}>
			{children}
			<Viewer state={state} onClose={close} onStep={step} />
		</LightboxContext.Provider>
	)
}

function Viewer({
	state,
	onClose,
	onStep,
}: {
	state: ViewerState | null
	onClose: () => void
	onStep: (by: number) => void
}) {
	const { t } = useLingui()
	const isOpen = state?.open === true
	useBackToClose(isOpen, onClose)
	const count = state?.images.length ?? 0
	const current = state?.images[state.index]
	const slideKey = `${isOpen}:${state?.index ?? -1}:${current?.src ?? ''}`
	const [trackedSlide, setTrackedSlide] = useState(slideKey)
	const [scale, setScale] = useState(1)
	const [offset, setOffset] = useState({ x: 0, y: 0 })
	const [panning, setPanning] = useState(false)
	if (trackedSlide !== slideKey) {
		setTrackedSlide(slideKey)
		setScale(1)
		setOffset({ x: 0, y: 0 })
		setPanning(false)
	}

	const applyScale = useCallback((next: number) => {
		const clamped = Math.min(4, Math.max(1, Math.round(next * 100) / 100))
		setScale(clamped)
		if (clamped <= 1) setOffset({ x: 0, y: 0 })
	}, [])

	const stepZoom = useCallback((delta: number) => {
		setScale((prev) => {
			const next = Math.min(4, Math.max(1, Math.round((prev + delta) * 100) / 100))
			if (next <= 1) setOffset({ x: 0, y: 0 })
			return next
		})
	}, [])

	// A horizontal swipe pages at 1x (phones have no side buttons over the picture); when zoomed in,
	// dragging pans the image instead.
	const swipe = useRef<{ x: number; y: number } | null>(null)
	const panStart = useRef<{
		x: number
		y: number
		originX: number
		originY: number
		pointerId: number
	} | null>(null)
	const swiped = useRef(false)
	const zoomPercent = Math.round(scale * 100)

	return (
		<Modal isOpen={isOpen} onOpenChange={(open) => !open && onClose()}>
			<Modal.Backdrop variant="blur" className="lightbox-backdrop">
				<Modal.Container size="full" className="lightbox">
					<Modal.Dialog aria-label={current?.alt || t`图片`} className="lightbox-dialog">
						<KeyboardScope>
							{isOpen && (
								<PageKeys step={onStep} zoomStep={stepZoom} resetZoom={() => applyScale(1)} />
							)}
							<div className="flex items-center gap-1.5 px-3 py-2">
								<p className="min-w-0 flex-1 truncate text-ui text-white/85">
									{current?.alt}
									{count > 1 && state !== null && (
										<span className="ml-2 text-white/60 tabular-nums">
											{state.index + 1} / {count}
										</span>
									)}
								</p>
								<IconButton
									label={t`缩小`}
									size="sm"
									isDisabled={scale <= 1}
									className="lightbox-control"
									onPress={() => stepZoom(-0.5)}
								>
									<ZoomOut aria-hidden />
								</IconButton>
								<Button
									tone="ghost"
									size="sm"
									aria-label={scale > 1 ? t`重置缩放` : t`放大`}
									className="lightbox-control min-w-12 px-1.5 text-meta tabular-nums"
									onPress={() => applyScale(scale > 1 ? 1 : 2)}
								>
									{zoomPercent}%
								</Button>
								<IconButton
									label={t`放大`}
									size="sm"
									isDisabled={scale >= 4}
									className="lightbox-control"
									onPress={() => stepZoom(0.5)}
								>
									<ZoomIn aria-hidden />
								</IconButton>
								{current !== undefined && (
									<a
										href={current.src}
										download
										className="button button--ghost button--icon-only button--sm lightbox-control"
										aria-label={t`下载原图`}
									>
										<Download aria-hidden />
									</a>
								)}
								<IconButton
									label={t`关闭`}
									size="sm"
									className="lightbox-control"
									onPress={onClose}
								>
									<X aria-hidden />
								</IconButton>
							</div>
							<div
								onWheel={(event) => {
									event.stopPropagation()
									stepZoom(event.deltaY < 0 ? 0.25 : -0.25)
								}}
								className={`relative flex min-h-0 flex-1 items-center justify-center overflow-hidden px-2 pb-4 sm:px-14 ${
									scale > 1 ? 'touch-none' : 'touch-pan-y'
								}`}
								onPointerDown={(event) => {
									if (
										event.target instanceof Element &&
										event.target.closest('button, a') !== null
									) {
										return
									}
									swiped.current = false
									if (scale > 1) {
										event.currentTarget.setPointerCapture(event.pointerId)
										panStart.current = {
											x: event.clientX,
											y: event.clientY,
											originX: offset.x,
											originY: offset.y,
											pointerId: event.pointerId,
										}
										setPanning(true)
										return
									}
									swipe.current = { x: event.clientX, y: event.clientY }
								}}
								onPointerMove={(event) => {
									const activePan = panStart.current
									if (activePan === null || activePan.pointerId !== event.pointerId) return
									const dx = event.clientX - activePan.x
									const dy = event.clientY - activePan.y
									if (Math.hypot(dx, dy) > 4) swiped.current = true
									const limit = Math.max(480, window.innerWidth * 0.5) * (scale - 1)
									const clamp = (value: number) => Math.max(-limit, Math.min(limit, value))
									setOffset({
										x: clamp(activePan.originX + dx),
										y: clamp(activePan.originY + dy),
									})
								}}
								onPointerUp={(event) => {
									const activePan = panStart.current
									if (activePan !== null && activePan.pointerId === event.pointerId) {
										panStart.current = null
										if (event.currentTarget.hasPointerCapture(event.pointerId)) {
											event.currentTarget.releasePointerCapture(event.pointerId)
										}
										setPanning(false)
										return
									}
									const start = swipe.current
									swipe.current = null
									if (start === null || count < 2) return
									const dx = event.clientX - start.x
									const dy = event.clientY - start.y
									if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.5) {
										swiped.current = true
										onStep(dx < 0 ? 1 : -1)
									}
								}}
								onPointerCancel={(event) => {
									const activePan = panStart.current
									if (activePan !== null && activePan.pointerId === event.pointerId) {
										panStart.current = null
										if (event.currentTarget.hasPointerCapture(event.pointerId)) {
											event.currentTarget.releasePointerCapture(event.pointerId)
										}
										setPanning(false)
									}
									swipe.current = null
								}}
								// A click beside the picture closes (only at 1x zoom and when not panning/swiping).
								onClick={(event) => {
									if (swiped.current) {
										swiped.current = false
										return
									}
									if (scale === 1 && event.target === event.currentTarget) onClose()
								}}
							>
								{current !== undefined && (
									<img
										key={current.src}
										src={current.src}
										alt={current.alt}
										draggable={false}
										onDoubleClick={(event) => {
											event.stopPropagation()
											applyScale(scale > 1 ? 1 : 2)
										}}
										style={{
											transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale})`,
											transition: panning ? 'none' : 'transform 160ms var(--stage-ease)',
										}}
										className={`animate-fade-in max-h-full max-w-full rounded-[2px] object-contain select-none ${
											scale > 1 ? 'cursor-grab active:cursor-grabbing' : 'cursor-zoom-in'
										}`}
									/>
								)}
								{/* Wide screens: beside the picture, in the side margins it leaves free. */}
								{count > 1 && (
									<>
										<IconButton
											label={t`上一张`}
											className="lightbox-control lightbox-nav left-2 max-sm:hidden"
											onPress={() => onStep(-1)}
										>
											<ChevronLeft aria-hidden />
										</IconButton>
										<IconButton
											label={t`下一张`}
											className="lightbox-control lightbox-nav right-2 max-sm:hidden"
											onPress={() => onStep(1)}
										>
											<ChevronRight aria-hidden />
										</IconButton>
									</>
								)}
							</div>
							{/* Phones: a picture fills the width, so the buttons go below it instead of over it. */}
							{count > 1 && state !== null && (
								<div className="flex items-center justify-center gap-6 px-3 pt-1 pb-[max(12px,env(safe-area-inset-bottom))] sm:hidden">
									<IconButton
										label={t`上一张`}
										className="lightbox-control"
										onPress={() => onStep(-1)}
									>
										<ChevronLeft aria-hidden />
									</IconButton>
									<span className="min-w-12 text-center text-ui text-white/70 tabular-nums">
										{state.index + 1} / {count}
									</span>
									<IconButton
										label={t`下一张`}
										className="lightbox-control"
										onPress={() => onStep(1)}
									>
										<ChevronRight aria-hidden />
									</IconButton>
								</div>
							)}
						</KeyboardScope>
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	)
}

/** The arrow and zoom keys operate while the viewer is open. */
function PageKeys({
	step,
	zoomStep,
	resetZoom,
}: {
	step: (by: number) => void
	zoomStep: (delta: number) => void
	resetZoom: () => void
}) {
	useHotkey('ArrowLeft', () => step(-1))
	useHotkey('ArrowRight', () => step(1))
	useHotkey('=', () => zoomStep(0.5))
	useHotkey('+', () => zoomStep(0.5))
	useHotkey('-', () => zoomStep(-0.5))
	useHotkey('0', resetZoom)
	return null
}
