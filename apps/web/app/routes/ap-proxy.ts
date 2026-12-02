import type { Route } from './+types/ap-proxy'
import { forwardToHost } from '../lib/proxy.server'

export function loader({ request }: Route.LoaderArgs) {
	return forwardToHost(request)
}

export function action({ request }: Route.ActionArgs) {
	return forwardToHost(request)
}
