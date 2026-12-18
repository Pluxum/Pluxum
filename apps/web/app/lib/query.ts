// TanStack Query, on trial for the requests plugin components make themselves (settings, follow
// state, hover previews). Page data stays with the route loaders. The request helpers
// (`getForumJson`, `postForumJson`, `postExtJson`) live in `@pluxum/ui`.

import { QueryClient } from '@tanstack/react-query'

export function createQueryClient(): QueryClient {
	return new QueryClient({
		defaultOptions: {
			queries: {
				// Settings and states change only when this visitor changes them, through a mutation
				// that writes the answer back; re-reading on every focus would only add requests.
				staleTime: 60_000,
				refetchOnWindowFocus: false,
				retry: 1,
			},
		},
	})
}
