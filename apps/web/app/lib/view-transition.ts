import { flushSync } from 'react-dom'

/*
 * State changes that are not navigations (folding the list, switching a tab, the theme) animate
 * through the same View Transitions as the stage: the change is rendered synchronously inside
 * the transition's update callback, so the browser can snapshot before and after.
 */

type ViewTransition = { finished: Promise<void>; skipTransition?: () => void }
type Doc = Document & {
	startViewTransition?: (update: () => void) => ViewTransition
}

let activeTransition: ViewTransition | null = null
let activeMotionToken = 0
let hasSavedMotion = false
let savedMotion: string | undefined

function reducedMotion(): boolean {
	return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * Runs `update` (which sets React state) inside a view transition, or directly where the browser
 * has none or the visitor asked for reduced motion. `motion` names the transition on
 * `<html data-stage-motion>` for its stylesheet; the stage's own value comes back afterwards.
 */
export function withViewTransition(update: () => void, motion = 'state'): void {
	const doc = document as Doc
	if (doc.startViewTransition === undefined || reducedMotion()) {
		update()
		return
	}
	if (activeTransition !== null) activeTransition.skipTransition?.()
	const token = ++activeMotionToken
	const root = document.documentElement
	if (!hasSavedMotion) {
		savedMotion = root.dataset.stageMotion
		hasSavedMotion = true
	}
	root.dataset.stageMotion = motion
	const transition = doc.startViewTransition(() => {
		flushSync(update)
	})
	activeTransition = transition
	// `finished` rejects when the browser aborts the transition (the page went to the background, or
	// another transition took over): the motion is restored all the same, and nobody awaits it.
	void transition.finished
		.finally(() => {
			if (token !== activeMotionToken) return
			activeTransition = null
			if (root.dataset.stageMotion === motion) {
				if (savedMotion === undefined) delete root.dataset.stageMotion
				else root.dataset.stageMotion = savedMotion
			}
			hasSavedMotion = false
			savedMotion = undefined
		})
		.catch(() => undefined)
}

/**
 * Switches the theme with the new colours spreading out in a circle from `origin` (the swatch
 * that was pressed). The whole page is one snapshot for it: `data-stage-motion="theme"` turns the
 * panes' own transition names off.
 */
export function withThemeReveal(update: () => void, origin: { x: number; y: number }): void {
	const root = document.documentElement
	const radius = Math.hypot(
		Math.max(origin.x, window.innerWidth - origin.x),
		Math.max(origin.y, window.innerHeight - origin.y),
	)
	root.style.setProperty('--reveal-x', `${origin.x}px`)
	root.style.setProperty('--reveal-y', `${origin.y}px`)
	root.style.setProperty('--reveal-r', `${radius}px`)
	withViewTransition(update, 'theme')
}

/**
 * Every View Transition, the router's navigations included, rejects `ready`, `updateCallbackDone`
 * and `finished` when the browser aborts it (a newer transition, a slow DOM update, a background
 * tab). Nothing here awaits those promises, so mark them handled once for the whole page instead of
 * reporting each abort as an unhandled rejection.
 */
export function guardViewTransitions(): void {
	const start: unknown = Reflect.get(document, 'startViewTransition')
	if (typeof start !== 'function') return
	Object.defineProperty(document, 'startViewTransition', {
		configurable: true,
		writable: true,
		value(this: Document, ...args: unknown[]): unknown {
			const transition: unknown = Reflect.apply(start, this, args)
			if (typeof transition === 'object' && transition !== null) {
				for (const key of ['ready', 'updateCallbackDone', 'finished']) {
					const settled: unknown = Reflect.get(transition, key)
					if (settled instanceof Promise) settled.catch(() => undefined)
				}
			}
			return transition
		},
	})
}
