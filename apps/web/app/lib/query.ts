// TanStack Query, on trial for the requests plugin components make themselves (settings, follow
// state, hover previews). Page data stays with the route loaders. The request helpers
// (`getForumJson`, `postForumJson`, `postExtJson`) live in `@pluxum/ui`.

import { QueryClient, type DefaultOptions } from '@tanstack/react-query'

import { whenHydrated } from './hydration'

/*
 * Several slots may read one query. An answer the first of them asked for must not be there when the
 * others wake: the server rendered them all without it.
 */
const answerAfterHydration: NonNullable<DefaultOptions['queries']>['behavior'] = {
	onFetch: (context) => {
		const ask = context.fetchFn
		context.fetchFn = async () => {
			const answer = await ask()
			await whenHydrated()
			return answer
		}
	},
}

export function createQueryClient(): QueryClient {
	return new QueryClient({
		defaultOptions: {
			queries: {
				// Settings and states change only when this visitor changes them, through a mutation
				// that writes the answer back; re-reading on every focus would only add requests.
				staleTime: 60_000,
				refetchOnWindowFocus: false,
				retry: 1,
				behavior: answerAfterHydration,
			},
		},
	})
}
