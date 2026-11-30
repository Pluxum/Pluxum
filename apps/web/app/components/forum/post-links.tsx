import { useEffect } from 'react'
import { useNavigate } from 'react-router'

/** Paths on this origin that are not pages: files, the API, feeds and extension actions. */
const NOT_A_PAGE = /^\/(?:api|ext)\/|\.(?:xml|webmanifest)$/

/** The in-forum page a click on a link inside a rendered post leads to; null to leave it alone. */
function pageOf(event: MouseEvent): string | null {
	if (event.defaultPrevented || event.button !== 0) return null
	if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null
	if (!(event.target instanceof Element)) return null
	const anchor = event.target.closest('a')
	if (anchor === null || anchor.closest('.post-body:not(.composer-editor)') === null) return null
	if (anchor.hasAttribute('download') || (anchor.target !== '' && anchor.target !== '_self')) {
		return null
	}
	let url: URL
	try {
		url = new URL(anchor.href, window.location.href)
	} catch {
		return null
	}
	if (url.origin !== window.location.origin || NOT_A_PAGE.test(url.pathname)) return null
	// A jump within this page (a footnote, an outline anchor) stays the browser's.
	if (url.pathname === window.location.pathname && url.search === window.location.search)
		return null
	return `${url.pathname}${url.search}${url.hash}`
}

/**
 * Links inside rendered posts (quote cards, mentions, topics, plain links to other threads) are
 * markup from the renderer, not router links, so a click on one would load the whole document
 * again. This turns such a click into a router navigation with the stage's view transition, like
 * every other link in the forum. Mounted once per page; draws nothing.
 */
export function PostLinks() {
	const navigate = useNavigate()
	useEffect(() => {
		const onClick = (event: MouseEvent) => {
			const to = pageOf(event)
			if (to === null) return
			event.preventDefault()
			void navigate(to, { viewTransition: true })
		}
		// Bubbling, so a spoiler's first click (capture, prevents the default) still only reveals it.
		document.addEventListener('click', onClick)
		return () => document.removeEventListener('click', onClick)
	}, [navigate])
	return null
}
