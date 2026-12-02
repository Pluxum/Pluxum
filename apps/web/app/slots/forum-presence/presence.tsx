import { Eye, PenLine } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useRouteLoaderData } from 'react-router'
import { useLingui } from '@lingui/react/macro'

import type { loader as rootLoader } from '../../root'
import type { SlotProps } from '../slots'

const EXT_ID = 'forum-presence'
const HEARTBEAT_MS = 20_000
const TYPING_THROTTLE_MS = 3_000

type Typer = Readonly<{ userId: string; handle: string; displayName: string }>
type PresenceView = Readonly<{ viewers: number; typers: readonly Typer[]; version: number }>

let tabClientId: string | null = null
function getClientId(): string {
	if (tabClientId !== null) return tabClientId
	tabClientId =
		typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
			? crypto.randomUUID()
			: `c-${Math.random().toString(36).slice(2, 12)}`
	return tabClientId
}

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null
}

function parsePresence(raw: unknown): PresenceView | null {
	if (!record(raw)) return null
	const { viewers, typers: rawTypers, version } = raw
	if (typeof viewers !== 'number' || !Array.isArray(rawTypers) || typeof version !== 'number') {
		return null
	}
	const typers: Typer[] = []
	for (const entry of rawTypers) {
		if (
			record(entry) &&
			typeof entry.userId === 'string' &&
			typeof entry.handle === 'string' &&
			typeof entry.displayName === 'string'
		) {
			typers.push({ userId: entry.userId, handle: entry.handle, displayName: entry.displayName })
		}
	}
	return { viewers, typers, version }
}

/** `thread.header`: live viewer count and active typers bar for the current thread. */
export function PresenceHeader({ thread }: SlotProps['thread.header']) {
	const { t, i18n } = useLingui()
	const viewerId = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer?.user?.id ?? null
	const [state, setState] = useState<PresenceView>({ viewers: 0, typers: [], version: 0 })

	useEffect(() => {
		let cancelled = false
		let gen = 0
		let controller: AbortController | null = null
		let timer: number | undefined

		const step = async (myGen: number, wait: boolean, version: number): Promise<void> => {
			if (cancelled || myGen !== gen || document.visibilityState !== 'visible') return
			controller = new AbortController()
			try {
				const qs = new URLSearchParams({
					threadId: thread.id,
					...(wait ? { wait: '1', version: String(version) } : {}),
				})
				const res = await fetch(`/api/forum/ext/${EXT_ID}/state?${qs.toString()}`, {
					headers: { accept: 'application/json' },
					signal: controller.signal,
				})
				if (cancelled || myGen !== gen) return
				if (res.ok) {
					const parsed = parsePresence(await res.json())
					const nextVersion = parsed?.version ?? version
					if (!cancelled && myGen === gen && parsed !== null) setState(parsed)
					timer = window.setTimeout(() => void step(myGen, true, nextVersion), 0)
					return
				}
				timer = window.setTimeout(() => void step(myGen, true, version), 3_000)
			} catch {
				if (cancelled || myGen !== gen) return
				timer = window.setTimeout(() => void step(myGen, true, version), 2_000)
			}
		}

		const onVisibility = () => {
			if (document.visibilityState !== 'visible') return
			gen += 1
			if (timer !== undefined) window.clearTimeout(timer)
			controller?.abort()
			void step(gen, false, 0)
		}
		document.addEventListener('visibilitychange', onVisibility)
		void step(gen, false, 0)
		return () => {
			cancelled = true
			if (timer !== undefined) window.clearTimeout(timer)
			document.removeEventListener('visibilitychange', onVisibility)
			controller?.abort()
		}
	}, [thread.id])

	const otherTypers = state.typers.filter((typer) => typer.userId !== viewerId)
	if (state.viewers === 0 && otherTypers.length === 0) return null

	const typerNames = otherTypers.map((typer) => typer.displayName)
	const names =
		typerNames.length <= 1
			? (typerNames[0] ?? '')
			: new Intl.ListFormat(i18n.locale, { style: 'narrow', type: 'conjunction' }).format(
					typerNames,
				)
	const viewerCount = state.viewers
	return (
		<div
			role="status"
			aria-live="polite"
			className="text-ink-weak animate-notice-in flex min-w-0 items-center gap-x-3 text-meta"
		>
			{viewerCount > 0 && (
				<span className="flex shrink-0 items-center gap-1 tabular-nums">
					<Eye aria-hidden size={13} />
					{t`${viewerCount} 人正在看`}
				</span>
			)}
			{otherTypers.length > 0 && (
				<span className="text-accent flex min-w-0 items-center gap-1">
					<PenLine aria-hidden size={13} className="shrink-0" />
					<span className="truncate">{t`${names} 正在回复…`}</span>
				</span>
			)}
		</div>
	)
}

/** `thread.view`: reports viewer heartbeat and typing status while the thread is visible. */
export function PresenceReporter({ thread }: SlotProps['thread.view']) {
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer?.user ?? null
	const lastTypingAt = useRef(0)

	useEffect(() => {
		const clientId = getClientId()
		let active = true

		const sendPing = (options?: { typing?: boolean; leaving?: boolean; keepalive?: boolean }) => {
			if (!active && !options?.leaving) return
			void fetch(`/api/forum/ext/${EXT_ID}/ping`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', accept: 'application/json' },
				body: JSON.stringify({
					threadId: thread.id,
					clientId,
					...(options?.typing ? { typing: true } : {}),
					...(options?.leaving ? { leaving: true } : {}),
				}),
				keepalive: options?.keepalive === true,
				credentials: 'same-origin',
			}).catch(() => undefined)
		}

		if (document.visibilityState === 'visible') sendPing()

		const timer = window.setInterval(() => {
			if (document.visibilityState === 'visible') sendPing()
		}, HEARTBEAT_MS)

		const onVisibility = () => {
			if (document.visibilityState === 'visible') sendPing()
		}
		document.addEventListener('visibilitychange', onVisibility)

		const onInput = (event: Event) => {
			if (viewer === null) return
			const target = event.target
			if (!(target instanceof Element)) return
			if (!target.matches('textarea, input[type="text"], [contenteditable="true"]')) return
			const now = Date.now()
			if (now - lastTypingAt.current < TYPING_THROTTLE_MS) return
			lastTypingAt.current = now
			sendPing({ typing: true })
		}
		document.addEventListener('input', onInput)

		const onPageHide = () => sendPing({ leaving: true, keepalive: true })
		window.addEventListener('pagehide', onPageHide)

		return () => {
			active = false
			window.clearInterval(timer)
			document.removeEventListener('visibilitychange', onVisibility)
			document.removeEventListener('input', onInput)
			window.removeEventListener('pagehide', onPageHide)
			sendPing({ leaving: true, keepalive: true })
		}
	}, [thread.id, viewer])

	return null
}
