import { useEffect } from 'react'
import { useLingui } from '@lingui/react/macro'

const SPOILER = '.post-body:not(.composer-editor) span.spoiler'

/**
 * Inline spoilers (`||…||`) in rendered posts: clicking or pressing Enter / Space toggles between
 * hidden and revealed. Links and buttons inside an already-revealed spoiler stay interactive.
 */
export function SpoilerReveal() {
	const { t } = useLingui()
	const hiddenLabel = t`剧透，点击显示`
	const shownLabel = t`已展开剧透，点击隐藏`
	useEffect(() => {
		const syncAria = (spoiler: HTMLElement) => {
			const revealed = 'revealed' in spoiler.dataset
			if (spoiler.tabIndex !== 0) spoiler.tabIndex = 0
			if (spoiler.getAttribute('role') !== 'button') spoiler.setAttribute('role', 'button')
			spoiler.setAttribute('aria-expanded', String(revealed))
			spoiler.setAttribute('aria-label', revealed ? shownLabel : hiddenLabel)
		}
		const prepare = () => {
			for (const spoiler of document.querySelectorAll<HTMLElement>(SPOILER)) {
				syncAria(spoiler)
			}
		}
		const toggle = (target: EventTarget | null, fromClick: boolean): boolean => {
			if (!(target instanceof Element)) return false
			const spoiler = target.closest<HTMLElement>(SPOILER)
			if (spoiler === null) return false
			const revealed = 'revealed' in spoiler.dataset
			if (revealed && fromClick) {
				// Let links, media or active text selections inside a revealed spoiler work normally.
				const interactive = target.closest('a, button, img')
				if (interactive !== null && spoiler.contains(interactive) && interactive !== spoiler) {
					return false
				}
				if ((window.getSelection()?.toString() ?? '') !== '') return false
			}
			if (revealed) {
				delete spoiler.dataset.revealed
			} else {
				spoiler.dataset.revealed = ''
			}
			syncAria(spoiler)
			return true
		}
		const onClick = (event: MouseEvent) => {
			if (toggle(event.target, true)) {
				event.preventDefault()
				event.stopPropagation()
			}
		}
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== 'Enter' && event.key !== ' ') return
			if (
				event.target instanceof Element &&
				event.target.matches(SPOILER) &&
				toggle(event.target, false)
			) {
				event.preventDefault()
				event.stopPropagation()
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
	}, [hiddenLabel, shownLabel])
	return null
}
