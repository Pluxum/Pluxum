import { useNavigationGuard, ConfirmDialog, type HeldNavigation } from '@pluxum/ui'
import { useLingui } from '@lingui/react/macro'
import { useEffect, useRef, useState, type RefObject } from 'react'
import type { BlockerFunction } from 'react-router'

type Attempt = Parameters<BlockerFunction>[0]

const leavesPage = ({ currentLocation, nextLocation }: Attempt) =>
	currentLocation.pathname !== nextLocation.pathname

/**
 * Asks before a navigation that would throw away unsaved changes. `leaves` says which ones do;
 * without it, any move to another page. Closing or reloading the tab asks as well, in the browser's
 * words. While `released` is set nothing is asked: the page is leaving on its own account.
 */
export function LeaveGuard({
	dirty,
	leaves,
	released,
	onDiscard,
}: {
	dirty: boolean
	leaves?: (attempt: Attempt) => boolean
	released?: RefObject<boolean>
	onDiscard: () => void
}) {
	const { t } = useLingui()
	const held = useRef<HeldNavigation | null>(null)
	const [asking, setAsking] = useState(false)
	useNavigationGuard(dirty, {
		blocks: (attempt) => released?.current !== true && (leaves ?? leavesPage)(attempt),
		onHeld: (navigation) => {
			held.current = navigation
			setAsking(true)
		},
	})
	useEffect(() => {
		if (!dirty) return undefined
		const ask = (event: BeforeUnloadEvent) => {
			if (released?.current !== true) event.preventDefault()
		}
		window.addEventListener('beforeunload', ask)
		return () => window.removeEventListener('beforeunload', ask)
	}, [dirty, released])
	return (
		<ConfirmDialog
			isOpen={asking}
			onOpenChange={(open) => {
				if (open) return
				setAsking(false)
				held.current?.cancel()
			}}
			title={t`放弃未保存的修改？`}
			confirmLabel={t`放弃`}
			onConfirm={() => {
				onDiscard()
				held.current?.proceed()
			}}
		/>
	)
}
