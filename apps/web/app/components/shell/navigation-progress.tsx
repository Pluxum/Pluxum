import { useEffect, useState } from 'react'
import { useNavigation } from 'react-router'

/**
 * A hairline progress bar across the top edge during slow client navigations: waits 120ms so
 * fast transitions stay invisible, then trickles forward and finishes smoothly on completion.
 */
export function NavigationProgress() {
	const loading = useNavigation().state === 'loading'
	const [phase, setPhase] = useState<'idle' | 'loading' | 'finishing'>('idle')

	if (!loading && phase === 'loading') setPhase('finishing')
	if (loading && phase === 'finishing') setPhase('idle')

	useEffect(() => {
		if (loading && phase === 'idle') {
			const timer = window.setTimeout(() => setPhase('loading'), 120)
			return () => window.clearTimeout(timer)
		}
		if (phase === 'finishing') {
			const timer = window.setTimeout(() => setPhase('idle'), 220)
			return () => window.clearTimeout(timer)
		}
		return undefined
	}, [loading, phase])

	if (phase === 'idle') return null

	return (
		<div
			aria-hidden
			className="pointer-events-none fixed inset-x-0 top-0 z-50 h-0.5 overflow-hidden"
		>
			<div
				className={`bg-accent h-full w-full origin-left ${
					phase === 'loading'
						? 'nav-progress-bar--loading'
						: 'scale-x-100 opacity-0 transition-[transform,opacity] duration-200 ease-[var(--stage-ease)]'
				}`}
			/>
		</div>
	)
}
