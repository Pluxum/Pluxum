import { useEffect } from 'react'
import { useLingui } from '@lingui/react/macro'

const HIDDEN = '.post-body:not(.composer-editor) span.spoiler:not([data-revealed])'

/**
 * Inline spoilers (`||…||`) in rendered posts: a click, or Enter / Space once focused, reveals one.
 * The renderer cannot give them focus or a role, so they get both here, as posts appear. Mounted
 * once per page; draws nothing.
 */
export function SpoilerReveal() {
	const { t } = useLingui()
	const label = t`剧透，点击显示`
	useEffect(() => {
		const prepare = () => {
			for (const spoiler of document.querySelectorAll<HTMLElement>(HIDDEN)) {
				if (spoiler.tabIndex === 0) continue
				spoiler.tabIndex = 0
				spoiler.setAttribute('role', 'button')
				spoiler.setAttribute('aria-label', label)
			}
		}
		const reveal = (target: EventTarget | null): boolean => {
			if (!(target instanceof Element)) return false
			const spoiler = target.closest<HTMLElement>(HIDDEN)
			if (spoiler === null) return false
			spoiler.dataset.revealed = ''
			spoiler.removeAttribute('role')
			spoiler.removeAttribute('aria-label')
			spoiler.removeAttribute('tabindex')
			return true
		}
		const onClick = (event: MouseEvent) => {
			// The first click shows the words; a link inside works from the second one.
			if (reveal(event.target)) event.preventDefault()
		}
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== 'Enter' && event.key !== ' ') return
			if (event.target instanceof Element && event.target.matches(HIDDEN) && reveal(event.target)) {
				event.preventDefault()
			}
		}
		let frame = 0
		const observer = new MutationObserver(() => {
			if (frame === 0) {
				frame = requestAnimationFrame(() => {
					frame = 0
					prepare()
				})
			}
		})
		observer.observe(document.body, { childList: true, subtree: true })
		prepare()
		document.addEventListener('click', onClick, true)
		document.addEventListener('keydown', onKey)
		return () => {
			observer.disconnect()
			if (frame !== 0) cancelAnimationFrame(frame)
			document.removeEventListener('click', onClick, true)
			document.removeEventListener('keydown', onKey)
		}
	}, [label])
	return null
}
