import { createContext, createElement, useContext, type Context, type ReactNode } from 'react'

export type UseDraft = (options: {
	key: string | undefined
	value: string
	pristine: () => boolean
	restore: (body: string) => void
	formOf: () => HTMLElement | null
}) => void

const useNoDraft: UseDraft = () => {}

export type PluxumUiTheme = 'nord' | 'dusk' | 'frost' | 'sand'

export interface PluxumUiContextValue {
	readonly theme: PluxumUiTheme
	readonly timeZone: string
	readonly useDraft: UseDraft
}

export const PluxumUiContext: Context<PluxumUiContextValue> = createContext<PluxumUiContextValue>({
	theme: 'nord',
	timeZone: 'Asia/Shanghai',
	useDraft: useNoDraft,
})

/**
 * Provides host UI theme state across shared host and dynamically loaded plugin bundles
 * so external HeroUI / React plugins read the same React Context instance.
 */
export function PluxumUiProvider(props: {
	readonly theme?: PluxumUiTheme
	readonly timeZone?: string
	readonly useDraft?: UseDraft
	readonly children: ReactNode
}): ReactNode {
	return createElement(
		PluxumUiContext.Provider,
		{
			value: {
				theme: props.theme ?? 'nord',
				timeZone: props.timeZone ?? 'Asia/Shanghai',
				useDraft: props.useDraft ?? useNoDraft,
			},
		},
		props.children,
	)
}

export function useUiTimeZone(): string {
	return useContext(PluxumUiContext).timeZone
}

export function usePluxumUiTheme(): PluxumUiTheme {
	return useContext(PluxumUiContext).theme
}
