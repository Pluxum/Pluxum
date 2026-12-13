import { createContext, createElement, useContext, type Context, type ReactNode } from 'react'

export { Button, buttonVariants } from '@heroui/react'

export type PluxumUiTheme = 'nord' | 'dusk' | 'frost' | 'sand'

export interface PluxumUiContextValue {
	readonly theme: PluxumUiTheme
}

export const PluxumUiContext: Context<PluxumUiContextValue> = createContext<PluxumUiContextValue>({
	theme: 'nord',
})

/**
 * Provides host UI theme state across shared host and dynamically loaded plugin bundles
 * so external HeroUI / React plugins read the same React Context instance.
 */
export function PluxumUiProvider(props: {
	readonly theme?: PluxumUiTheme
	readonly children: ReactNode
}): ReactNode {
	return createElement(
		PluxumUiContext.Provider,
		{ value: { theme: props.theme ?? 'nord' } },
		props.children,
	)
}

export function usePluxumUiTheme(): PluxumUiTheme {
	return useContext(PluxumUiContext).theme
}
