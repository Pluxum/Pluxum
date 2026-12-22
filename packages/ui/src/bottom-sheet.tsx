import { X } from 'lucide-react'
import { useRef, useState } from 'react'
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components'
import { useLingui } from '@lingui/react/macro'

import { IconButton } from './button.tsx'
import { KeyboardScope } from './keyboard-scope.tsx'
import { useBackToClose } from './navigation-guard.tsx'

/**
 * Accessible mobile bottom sheet built on React Aria's `ModalOverlay` and `Modal`.
 * Uses `dvh` so virtual keyboards never push the header or action controls offscreen. The browser's
 * back button closes it before it leaves the page.
 */
export function BottomSheet({
	isOpen,
	onOpenChange,
	title,
	isDismissable = true,
	bodyClassName,
	children,
}: {
	isOpen: boolean
	onOpenChange: (open: boolean) => void
	title: string
	isDismissable?: boolean
	bodyClassName?: string
	children: React.ReactNode | ((close: () => void) => React.ReactNode)
}) {
	const { t } = useLingui()
	useBackToClose(isOpen && isDismissable, () => onOpenChange(false))
	const [trackedOpen, setTrackedOpen] = useState(isOpen)
	const [dragY, setDragY] = useState(0)
	const [dragging, setDragging] = useState(false)
	const [dragDismissing, setDragDismissing] = useState(false)
	const dragStartRef = useRef<{ y: number; time: number; pointerId: number } | null>(null)
	if (trackedOpen !== isOpen) {
		setTrackedOpen(isOpen)
		if (isOpen) {
			setDragY(0)
			setDragging(false)
			setDragDismissing(false)
		}
	}

	const onHandlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
		if (!isDismissable) return
		if (event.pointerType === 'mouse' && event.button !== 0) return
		if (
			event.target instanceof Element &&
			event.target.closest('button, a, input, [role="button"]') !== null
		) {
			return
		}
		event.currentTarget.setPointerCapture(event.pointerId)
		dragStartRef.current = {
			y: event.clientY,
			time: event.timeStamp,
			pointerId: event.pointerId,
		}
		setDragging(true)
	}

	const onHandlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
		const start = dragStartRef.current
		if (start === null || start.pointerId !== event.pointerId) return
		setDragY(Math.max(0, event.clientY - start.y))
	}

	const endDrag = (event: React.PointerEvent<HTMLDivElement>, close: () => void) => {
		const start = dragStartRef.current
		if (start === null || start.pointerId !== event.pointerId) return
		dragStartRef.current = null
		if (event.currentTarget.hasPointerCapture(event.pointerId)) {
			event.currentTarget.releasePointerCapture(event.pointerId)
		}
		const dy = Math.max(0, event.clientY - start.y)
		const elapsed = Math.max(1, event.timeStamp - start.time)
		const velocity = dy / elapsed
		setDragging(false)
		if (event.type === 'pointerup' && (dy > 88 || (dy > 28 && velocity > 0.45))) {
			// Keep the dragged offset and slide straight down off-screen instead of snapping back to 0.
			setDragDismissing(true)
			close()
			return
		}
		setDragY(0)
	}

	return (
		<ModalOverlay
			isOpen={isOpen}
			onOpenChange={onOpenChange}
			isDismissable={isDismissable}
			className="bottom-sheet-overlay bg-scrim fixed inset-0 z-(--z-index-overlay) flex flex-col justify-end"
		>
			<Modal
				data-drag-dismiss={dragDismissing ? 'true' : undefined}
				className="bottom-sheet-modal w-full outline-none"
			>
				<Dialog
					style={{
						transform: dragDismissing ? 'translate3d(0, 100%, 0)' : `translate3d(0, ${dragY}px, 0)`,
						transition: dragging
							? 'none'
							: dragDismissing
								? 'transform 200ms var(--stage-ease-in)'
								: 'transform 200ms var(--stage-ease)',
					}}
					className="border-line bg-panel shadow-overlay flex max-h-[85dvh] w-full flex-col rounded-t-[2px] border-t pb-[env(safe-area-inset-bottom)] outline-none"
				>
					{({ close }) => (
						<KeyboardScope>
							<div
								onPointerDown={onHandlePointerDown}
								onPointerMove={onHandlePointerMove}
								onPointerUp={(event) => endDrag(event, close)}
								onPointerCancel={(event) => endDrag(event, close)}
								className={isDismissable ? 'touch-none select-none' : undefined}
							>
								<div className="pt-2 pb-1">
									<div
										aria-hidden
										className={`bg-line mx-auto h-1 w-9 shrink-0 rounded-[2px] ${
											isDismissable ? 'cursor-grab active:cursor-grabbing' : ''
										}`}
									/>
								</div>
								<div className="border-line flex shrink-0 items-center justify-between gap-2 border-b px-4 pb-2.5 pt-1">
									<Heading
										slot="title"
										className="text-ink-strong min-w-0 truncate text-heading font-bold"
									>
										{title}
									</Heading>
									<IconButton label={t`关闭`} tone="ghost" size="sm" onPress={close}>
										<X aria-hidden />
									</IconButton>
								</div>
							</div>
							<div className={bodyClassName ?? 'min-h-0 flex-1 overflow-y-auto px-4 py-3'}>
								{typeof children === 'function' ? children(close) : children}
							</div>
						</KeyboardScope>
					)}
				</Dialog>
			</Modal>
		</ModalOverlay>
	)
}
