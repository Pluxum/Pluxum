import type { ComposerOptionsState, ScheduleOptionMode } from '@pluxum/sdk/web'
import { createContext, useCallback, useContext, useMemo, useState } from 'react'

export type { ComposerOptionsState, ScheduleOptionMode }

const NOOP = () => undefined

const DEFAULT_OPTIONS: ComposerOptionsState = {
	inProvider: false,
	scheduleMode: 'none',
	hasPoll: false,
	hasBounty: false,
	hasLive: false,
	anonymous: false,
	title: '',
	setScheduleMode: NOOP,
	setHasPoll: NOOP,
	setHasBounty: NOOP,
	setHasLive: NOOP,
	setAnonymous: NOOP,
	setTitle: NOOP,
}

const ComposerOptionsContext = createContext<ComposerOptionsState>(DEFAULT_OPTIONS)

/**
 * Shared state for opening-post modifiers in `ThreadNew`, coordinating mutual exclusions
 * (`scheduleAt`/`capsuleUnlockAt` vs `poll`/`bounty`/`live`), submit CTA copy, and title hints.
 */
export function ComposerOptionsProvider({
	initialTitle = '',
	children,
}: {
	initialTitle?: string
	children: React.ReactNode
}) {
	const [scheduleMode, setScheduleMode] = useState<ScheduleOptionMode>('none')
	const [hasPoll, setHasPoll] = useState(false)
	const [hasBounty, setHasBounty] = useState(false)
	const [hasLive, setHasLive] = useState(false)
	const [anonymous, setAnonymous] = useState(false)
	const [title, setTitle] = useState(initialTitle)

	const safeSetScheduleMode = useCallback((mode: ScheduleOptionMode) => setScheduleMode(mode), [])
	const safeSetHasPoll = useCallback((on: boolean) => setHasPoll(on), [])
	const safeSetHasBounty = useCallback((on: boolean) => setHasBounty(on), [])
	const safeSetHasLive = useCallback((on: boolean) => setHasLive(on), [])
	const safeSetAnonymous = useCallback((on: boolean) => setAnonymous(on), [])
	const safeSetTitle = useCallback((next: string) => setTitle(next), [])

	const value = useMemo<ComposerOptionsState>(
		() => ({
			inProvider: true,
			scheduleMode,
			hasPoll,
			hasBounty,
			hasLive,
			anonymous,
			title,
			setScheduleMode: safeSetScheduleMode,
			setHasPoll: safeSetHasPoll,
			setHasBounty: safeSetHasBounty,
			setHasLive: safeSetHasLive,
			setAnonymous: safeSetAnonymous,
			setTitle: safeSetTitle,
		}),
		[
			scheduleMode,
			hasPoll,
			hasBounty,
			hasLive,
			anonymous,
			title,
			safeSetScheduleMode,
			safeSetHasPoll,
			safeSetHasBounty,
			safeSetHasLive,
			safeSetAnonymous,
			safeSetTitle,
		],
	)

	return <ComposerOptionsContext.Provider value={value}>{children}</ComposerOptionsContext.Provider>
}

export function useComposerOptions(): ComposerOptionsState {
	return useContext(ComposerOptionsContext)
}
