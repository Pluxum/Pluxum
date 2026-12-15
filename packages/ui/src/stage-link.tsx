import { useCallback, type ComponentProps } from 'react'
import { Link, useNavigate } from 'react-router'

export function StageLink(props: ComponentProps<typeof Link>) {
	return <Link viewTransition {...props} />
}

/** `navigate()` with the stage's view transition. */
export function useStageNavigate() {
	const navigate = useNavigate()
	return useCallback(
		(to: string, options?: { replace?: boolean }) =>
			navigate(to, { ...options, viewTransition: true }),
		[navigate],
	)
}
