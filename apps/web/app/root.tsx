// First, so older engines have these APIs before any other module runs.
import './lib/polyfills'
// Self-hosted fonts (Fontsource), weights 400 and 700 only. Every face is split by unicode range
// (Latin, Latin Extended, Vietnamese, Greek, Cyrillic for Plex and JetBrains Mono; slices of the
// Han range for Noto Sans SC), so a page downloads only the slices for the characters it shows.
// Plex ships true italics for emphasis in posts; Han has no italic and keeps a slanted upright.
import '@fontsource/ibm-plex-sans/400.css'
import '@fontsource/ibm-plex-sans/400-italic.css'
import '@fontsource/ibm-plex-sans/700.css'
import '@fontsource/ibm-plex-sans/700-italic.css'
import '@fontsource/noto-sans-sc/400.css'
import '@fontsource/noto-sans-sc/700.css'
import '@fontsource/jetbrains-mono/400.css'
import '@fontsource/jetbrains-mono/700.css'
import { I18nProvider } from '@lingui/react'
import { HotkeysProvider } from '@tanstack/react-hotkeys'
import { QueryClientProvider } from '@tanstack/react-query'
import { t as tm } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { ArrowLeft, Home, LogIn, Search, TriangleAlert } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import {
	isRouteErrorResponse,
	Links,
	Meta,
	Outlet,
	Scripts,
	ScrollRestoration,
	useLocation,
	useMatches,
	useRouteLoaderData,
	type ShouldRevalidateFunctionArgs,
} from 'react-router'

import type { Route } from './+types/root'
import 'lenis/dist/lenis.css'
import './app.css'
import { Shell } from './components/shell/shell'
import { useTheme } from './components/shell/theme-picker'
import { DockProvider } from './components/dock/composer-dock'
import { HoverCards } from './components/hover/hover-cards'
import { PostLinks } from './components/forum/post-links'
import { SpoilerReveal } from './components/forum/spoilers'
import { PostEmbedSlots } from './slots/slots'
import { WindowSmoothScroll } from './components/stage/smooth-scroll'
import { GlobalShortcuts } from './components/shell/shortcuts'
import { ShortcutSheet } from './components/shell/shortcut-sheet'
import { ActiveEditorsProvider } from './lib/active-editors'
import { PaletteProvider } from './components/palette/command-palette'
import {
	LightboxProvider,
	Button,
	ButtonAnchor,
	ButtonLink,
	NavigationGuards,
	PluxumUiProvider,
} from '@pluxum/ui'
import { forumApi } from './lib/forum-api.server'
import { loginHref } from './lib/login'
import { publicMarketEnabled } from './lib/market.server'
import { HydrationMark } from './lib/hydration'
import { pageTitle, siteOf, threadCardsAvailable } from './lib/site'
import { focusFromRequest } from './lib/focus'
import { sideFoldFromRequest } from './lib/side-fold'
import { createI18n, i18nOfRoot } from './lib/i18n'
import { watchPluginEpoch } from './lib/plugin-epoch'
import { webHostBridge } from './lib/web-host'
import { WebHostProvider } from '@pluxum/sdk/web'
import { installedPluginAssets } from './lib/installed-plugins.server'
import { loadWebPlugins } from './lib/web-plugins'
import { pluxumServerContext } from './server-context'
import { loadMessages } from './lib/i18n.server'
import { DEFAULT_LOCALE, localeFromRequest } from './lib/locale'
import { rememberTimeZone, timeZoneFromRequest, useTimeZone } from './lib/timezone'
import { useDraft } from './lib/drafts'
import { railFromRequest } from './lib/rail'
import { isDarkTheme, themeFromRequest, themePageColor } from './lib/theme'
import { setFetchI18n } from './lib/resilient-fetch'
import { appHotkeys, platformFromRequest } from './lib/hotkeys'
import { createQueryClient } from './lib/query'
import { isExtensionRunning } from './lib/extensions'
import { onlyPanelChanged } from './lib/revalidate'

// Who is browsing, what the forum allows, and the visitor's theme. Child routes read it through
// useRouteLoaderData('root').
export async function loader({ request, context }: Route.LoaderArgs) {
	// Plugin components render on the server too; their web entries load once per process.
	const [answer] = await Promise.all([forumApi.meta(request), loadWebPlugins()])
	const forumMeta = answer.ok ? answer.value : null
	let unreadNotifications = 0
	if (forumMeta?.viewer.user != null && isExtensionRunning(forumMeta, 'forum-notifications')) {
		const unread = await forumApi.unreadNotificationsCount(request)
		if (unread.ok) unreadNotifications = unread.value.count
	}
	// Staff see how many reports wait, beside the moderation entry.
	let pendingReports = 0
	if (
		forumMeta?.viewer.permissions.includes('moderation.reports') === true &&
		isExtensionRunning(forumMeta, 'forum-moderation')
	) {
		const open = await forumApi.openReportsCount(request)
		if (open.ok) pendingReports = open.value.count
	}
	// The shell still renders when the API is down; the page below reports the failure itself.
	const locale = localeFromRequest(request)
	const server = context.get(pluxumServerContext)
	return {
		meta: forumMeta,
		// The plugin set this page was rendered with; see lib/plugin-epoch.
		pluginEpoch: server.epoch,
		// Frontends of plugins installed on this site; the browser loads them before hydration.
		installedPlugins: installedPluginAssets(server.runtime),
		unreadNotifications,
		pendingReports,
		publicMarket: publicMarketEnabled(),
		locale,
		timeZone: timeZoneFromRequest(request),
		// The whole catalog rides along with the document, so the browser hydrates in the same
		// language the server rendered. Switching language revalidates this loader.
		messages: await loadMessages(locale),
		theme: themeFromRequest(request, forumMeta?.site.defaultTheme),
		rail: railFromRequest(request),
		focusReading: focusFromRequest(request),
		sideFolded: sideFoldFromRequest(request),
		// Shortcut labels (⌘ K or Ctrl K) render the same on the server and after hydration.
		platform: platformFromRequest(request),
		// Social cards need an absolute image URL; behind the TLS proxy request.url says http://.
		origin: process.env.FORUM_WEB_PUBLIC_ORIGIN || new URL(request.url).origin,
	}
}

/** Opening a panel of the same page (`?plugin=`) changes nothing this loader reads. */
export function shouldRevalidate(args: ShouldRevalidateFunctionArgs): boolean {
	return onlyPanelChanged(args) ? false : args.defaultShouldRevalidate
}

/**
 * Pages name themselves with their own meta(), which replaces this one. What is left is a page that
 * failed: the document then renders the root's meta alone.
 */
export function meta({ loaderData, error }: Route.MetaArgs): Route.MetaDescriptors {
	if (error === undefined) return [{ title: pageTitle(loaderData) }]
	const i18n = i18nOfRoot(loaderData)
	const missing = isRouteErrorResponse(error) && error.status === 404
	return [{ title: pageTitle(loaderData, missing ? tm(i18n)`页面不存在` : tm(i18n)`出错了`) }]
}

function hasSocialImage(handle: unknown): boolean {
	return typeof handle === 'object' && handle !== null && 'socialImage' in handle
}

export function Layout({ children }: { children: React.ReactNode }) {
	const timeZone = useTimeZone()
	const theme = useTheme()
	// Routes' own meta() replaces the root's, so the site-wide social card is written here.
	const root = useRouteLoaderData<typeof loader>('root')
	const origin = root?.origin
	const site = siteOf(root)
	// A route whose handle says `socialImage` writes its own og:image while cards are served.
	const matches = useMatches()
	const ownImage =
		threadCardsAvailable(root) &&
		matches.some((match) => hasSocialImage(match.handle) && match.loaderData !== undefined)
	const plugins = root?.installedPlugins
	const locale = root?.locale ?? DEFAULT_LOCALE
	// Without a root loader result (it failed) the source language, Chinese, is shown as written.
	const i18n = useMemo(() => createI18n(locale, root?.messages), [locale, root?.messages])
	useEffect(() => setFetchI18n(i18n), [i18n])
	return (
		// HeroUI picks its light or dark base from the class; app.css maps every colour from data-theme.
		<html lang={locale} data-theme={theme} className={isDarkTheme(theme) ? 'dark' : 'light'}>
			<head>
				<meta charSet="utf-8" />
				<meta name="viewport" content="width=device-width, initial-scale=1" />
				<meta property="og:site_name" content={site.name} />
				{origin !== undefined && !ownImage && (
					<>
						<meta property="og:image" content={`${origin}${site.brand.social ?? '/og.png'}`} />
						<meta property="og:image:width" content="1200" />
						<meta property="og:image:height" content="630" />
					</>
				)}
				{/* An uploaded icon replaces the built-in mark (served from public/; the SVG one
				    switches between the dark and light mark with the browser's colour scheme). */}
				{site.brand.icon !== null ? (
					<>
						<link rel="icon" href={site.brand.icon} />
						<link rel="apple-touch-icon" href={site.brand.icon} />
					</>
				) : (
					<>
						<link rel="icon" href="/favicon.svg" type="image/svg+xml" />
						<link rel="apple-touch-icon" href="/apple-touch-icon.png" />
					</>
				)}
				<link rel="alternate" type="application/atom+xml" href="/feed.xml" title={site.name} />
				<link rel="manifest" href="/manifest.webmanifest" />
				<meta name="theme-color" content={themePageColor(theme)} />
				<meta name="twitter:card" content="summary_large_image" />
				<Meta />
				<Links />
				{/* entry.client imports these modules by their `data-pluxum-plugin` links. */}
				{plugins?.scripts.map(({ id, href }) => (
					<link key={id} rel="modulepreload" href={href} data-pluxum-plugin={id} />
				))}
				{plugins?.styles.map((href) => (
					<link key={href} rel="stylesheet" href={href} />
				))}
			</head>
			<body>
				<I18nProvider i18n={i18n}>
					{/* oxlint-disable-next-line react/hooks -- The imported draft hook is stable for this provider's lifetime. */}
					<PluxumUiProvider timeZone={timeZone} useDraft={useDraft}>
						{children}
					</PluxumUiProvider>
				</I18nProvider>
				<HydrationMark />
				<ScrollRestoration />
				<Scripts />
			</body>
		</html>
	)
}

export default function App({ loaderData }: Route.ComponentProps) {
	// One per page load (and per request on the server), never shared between visitors.
	const [queryClient] = useState(createQueryClient)
	// Tells the server the visitor's time zone for its next render.
	useEffect(() => rememberTimeZone(loaderData.timeZone), [loaderData.timeZone])
	// Once per page: a changed plugin set turns the next navigation into a full page load.
	const [initialEpoch] = useState(loaderData.pluginEpoch)
	useEffect(() => watchPluginEpoch(initialEpoch), [initialEpoch])
	// Shows push notices and makes the forum installable; pages never depend on it.
	useEffect(() => {
		void navigator.serviceWorker?.register('/sw.js').catch(() => undefined)
	}, [])
	// A key a widget already handled (React Aria's menus and fields, the rich editor's keymap) is
	// not a shortcut as well.
	const hotkeyDefaults = {
		platform: loaderData.platform,
		hotkey: { ignoreDefaultPrevented: true },
	}
	return (
		<QueryClientProvider client={queryClient}>
			<WebHostProvider bridge={webHostBridge}>
				<HotkeysProvider appHotkeys={appHotkeys} defaultOptions={hotkeyDefaults}>
					<LightboxProvider>
						<ActiveEditorsProvider>
							<DockProvider>
								<PaletteProvider>
									<NavigationGuards />
									<GlobalShortcuts />
									<ShortcutSheet />
									<WindowSmoothScroll />
									<HoverCards />
									<SpoilerReveal />
									<PostLinks />
									<PostEmbedSlots meta={loaderData.meta} />
									<Shell meta={loaderData.meta}>
										<Outlet />
									</Shell>
								</PaletteProvider>
							</DockProvider>
						</ActiveEditorsProvider>
					</LightboxProvider>
				</HotkeysProvider>
			</WebHostProvider>
		</QueryClientProvider>
	)
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
	// Present when only a page below failed; the shell then still knows who is browsing.
	const root = useRouteLoaderData<typeof loader>('root')
	const location = useLocation()
	const { t } = useLingui()
	// This stands in for App, providers included: the shell's extension slots still query.
	const [queryClient] = useState(createQueryClient)
	let status: number | undefined
	let details = t`出现错误`
	let stack: string | undefined
	if (isRouteErrorResponse(error)) {
		status = error.status
		// Loaders pass the forum API's own message along as the response body.
		details =
			typeof error.data === 'string' && error.data !== ''
				? error.data
				: error.status === 404
					? t`页面不存在`
					: details
	} else if (import.meta.env.DEV && error instanceof Error) {
		details = error.message
		stack = error.stack
	}
	const canSearch = root?.meta?.search.available === true
	const needsLogin =
		(status === 401 || status === 403) &&
		root?.meta?.viewer.user == null &&
		root?.meta?.auth.loginAvailable === true
	const hotkeyDefaults = {
		platform: root?.platform,
		hotkey: { ignoreDefaultPrevented: true },
	}
	return (
		<QueryClientProvider client={queryClient}>
			<WebHostProvider bridge={webHostBridge}>
				<HotkeysProvider appHotkeys={appHotkeys} defaultOptions={hotkeyDefaults}>
					<PaletteProvider>
						<Shell meta={root?.meta ?? null} standalone>
							<div className="flex flex-col items-center gap-3 py-16 text-center">
								<TriangleAlert aria-hidden size={24} className="text-ink-weak" strokeWidth={1.75} />
								<h1 className="text-ink-strong text-[32px] leading-none font-bold tabular-nums">
									{status ?? t`出错了`}
								</h1>
								<p className="text-ink max-w-md">{details}</p>
								<div className="mt-2 flex flex-wrap items-center justify-center gap-2">
									{needsLogin && (
										<ButtonAnchor
											href={loginHref(root?.meta?.auth, `${location.pathname}${location.search}`)}
											tone="primary"
										>
											<LogIn aria-hidden />
											<Trans>登录</Trans>
										</ButtonAnchor>
									)}
									<Button tone="ghost" onPress={() => window.history.back()}>
										<ArrowLeft aria-hidden />
										<Trans>返回上一页</Trans>
									</Button>
									<ButtonLink to="/" tone="secondary">
										<Home aria-hidden />
										<Trans>返回首页</Trans>
									</ButtonLink>
									{canSearch && (
										<ButtonLink to="/search" tone="ghost">
											<Search aria-hidden />
											<Trans>搜索</Trans>
										</ButtonLink>
									)}
								</div>
							</div>
							{stack !== undefined && (
								<pre className="border-line bg-panel text-ink-weak mt-4 overflow-x-auto rounded-[2px] border p-4 font-mono text-meta">
									<code>{stack}</code>
								</pre>
							)}
						</Shell>
					</PaletteProvider>
				</HotkeysProvider>
			</WebHostProvider>
		</QueryClientProvider>
	)
}
