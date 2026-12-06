import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'

type ActiveEditorsApi = Readonly<{
	count: number
	acquire: () => () => void
}>

const ActiveEditorsContext = createContext<ActiveEditorsApi>({
	count: 0,
	acquire: () => () => undefined,
})

/**
 * Tracks active inline editors (edit-post, floor reply, annotation composer) so page-level Esc
 * navigation (`thread.close`) never closes the thread out from under an open editor.
 */
export function ActiveEditorsProvider({ children }: { children: React.ReactNode }) {
	const [count, setCount] = useState(0)
	const acquire = useCallback(() => {
		setCount((c) => c + 1)
		let released = false
		return () => {
			if (released) return
			released = true
			setCount((c) => Math.max(0, c - 1))
		}
	}, [])
	const value = useMemo<ActiveEditorsApi>(() => ({ count, acquire }), [count, acquire])
	return <ActiveEditorsContext.Provider value={value}>{children}</ActiveEditorsContext.Provider>
}

/** Registers an active inline editor while `active` is true. */
export function useActiveEditor(active = true): void {
	const { acquire } = useContext(ActiveEditorsContext)
	useEffect(() => {
		if (!active) return undefined
		return acquire()
	}, [active, acquire])
}

/** True whenever at least one inline editor is open on the page. */
export function useHasActiveEditor(): boolean {
	return useContext(ActiveEditorsContext).count > 0
}
