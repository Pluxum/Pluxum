import { Modal } from '@heroui/react'
import { ChevronLeft, ChevronRight, Download, X } from 'lucide-react'
import { useHotkey } from '@tanstack/react-hotkeys'
import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react'
import { useLingui } from '@lingui/react/macro'

import { IconButton } from './button'
import { KeyboardScope } from './keyboard-scope'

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
	if (!(target instanceof HTMLImageElement) || !target.matches(VIEWABLE)) return null
	const all = [...container.querySelectorAll<HTMLImageElement>(VIEWABLE)]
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
	const count = state?.images.length ?? 0
	const current = state?.images[state.index]
	// A horizontal swipe pages too (phones have no side buttons over the picture). The click that
	// ends a swipe must not count as a click beside the picture, which closes the viewer.
	const swipe = useRef<{ x: number; y: number } | null>(null)
	const swiped = useRef(false)
	return (
		<Modal isOpen={isOpen} onOpenChange={(open) => !open && onClose()}>
			<Modal.Backdrop variant="blur" className="lightbox-backdrop">
				<Modal.Container size="full" className="lightbox">
					<Modal.Dialog aria-label={current?.alt || t`图片`} className="lightbox-dialog">
						<KeyboardScope>
							{isOpen && <PageKeys step={onStep} />}
							<div className="flex items-center gap-2 px-3 py-2">
								<p className="min-w-0 flex-1 truncate text-ui text-white/85">
									{current?.alt}
									{count > 1 && state !== null && (
										<span className="ml-2 text-white/60 tabular-nums">
											{state.index + 1} / {count}
										</span>
									)}
								</p>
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
								className="relative flex min-h-0 flex-1 touch-pan-y items-center justify-center px-2 pb-4 sm:px-14"
								onPointerDown={(event) => {
									swipe.current = { x: event.clientX, y: event.clientY }
									swiped.current = false
								}}
								onPointerUp={(event) => {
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
								// A click beside the picture closes, as on the backdrop.
								onClick={(event) => {
									if (swiped.current) {
										swiped.current = false
										return
									}
									if (event.target === event.currentTarget) onClose()
								}}
							>
								{current !== undefined && (
									<img
										key={current.src}
										src={current.src}
										alt={current.alt}
										className="max-h-full max-w-full rounded-[2px] object-contain select-none"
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

/** The arrow keys page through the images while the viewer is open. */
function PageKeys({ step }: { step: (by: number) => void }) {
	useHotkey('ArrowLeft', () => step(-1))
	useHotkey('ArrowRight', () => step(1))
	return null
}
