import { useEffect, useRef, useState } from 'react'
import { useNavigation } from 'react-router'

/**
 * A hairline progress bar across the top edge during slow client navigations: waits 300ms so
 * ordinary transitions stay invisible, then smoothly trickles forward and finishes to 100% from its
 * live scaleX position before fading out.
 */
export function NavigationProgress() {
	const loading = useNavigation().state !== 'idle'
	const [phase, setPhase] = useState<'idle' | 'loading' | 'finishing'>('idle')
	const barRef = useRef<HTMLDivElement>(null)
	const animationRef = useRef<Animation | null>(null)

	if (!loading && phase === 'loading') setPhase('finishing')

	useEffect(() => {
		if (loading && phase === 'idle') {
			const timer = window.setTimeout(() => setPhase('loading'), 300)
			return () => window.clearTimeout(timer)
		}
		if (loading && phase === 'finishing') {
			const timer = window.setTimeout(() => setPhase('loading'), 300)
			return () => window.clearTimeout(timer)
		}
		if (phase === 'finishing') {
			const timer = window.setTimeout(() => setPhase('idle'), 240)
			return () => window.clearTimeout(timer)
		}
		return undefined
	}, [loading, phase])

	useEffect(() => {
		const bar = barRef.current
		if (bar === null) return undefined
		const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
		const canAnimate = typeof bar.animate === 'function'
		if (phase === 'loading') {
			animationRef.current?.cancel()
			if (reduced || !canAnimate) {
				bar.style.transform = 'scaleX(0.7)'
				bar.style.opacity = '1'
				return undefined
			}
			animationRef.current = bar.animate(
				[
					{ transform: 'scaleX(0)', opacity: 1, offset: 0 },
					{ transform: 'scaleX(0.38)', opacity: 1, offset: 0.25 },
					{ transform: 'scaleX(0.72)', opacity: 1, offset: 0.65 },
					{ transform: 'scaleX(0.86)', opacity: 1, offset: 1 },
				],
				{
					duration: 6000,
					easing: 'cubic-bezier(0.1, 0.8, 0.2, 1)',
					fill: 'forwards',
				},
			)
			return undefined
		}
		if (phase === 'finishing') {
			const currentTransform = getComputedStyle(bar).transform
			const startTransform = currentTransform === 'none' ? 'scaleX(0.86)' : currentTransform
			animationRef.current?.cancel()
			if (reduced || !canAnimate) {
				bar.style.transform = 'scaleX(1)'
				bar.style.opacity = '0'
				return undefined
			}
			animationRef.current = bar.animate(
				[
					{ transform: startTransform, opacity: 1 },
					{ transform: 'scaleX(1)', opacity: 1, offset: 0.65 },
					{ transform: 'scaleX(1)', opacity: 0 },
				],
				{
					duration: 240,
					easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
					fill: 'forwards',
				},
			)
			return undefined
		}
		animationRef.current?.cancel()
		animationRef.current = null
		return undefined
	}, [phase])

	if (phase === 'idle') return null

	return (
		<div
			aria-hidden
			className="pointer-events-none fixed inset-x-0 top-0 z-50 h-0.5 overflow-hidden"
		>
			<div ref={barRef} className="bg-accent h-full w-full origin-left" />
		</div>
	)
}
