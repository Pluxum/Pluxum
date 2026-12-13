import type { Route } from './+types/admin-check'
import { PermissionCheck } from '../components/admin/permission-check'
import { forumApi, orThrow } from '../lib/forum-api.server'

export async function loader({ request }: Route.LoaderArgs) {
	return { view: orThrow(await forumApi.adminRoles(request)) }
}

export default function AdminCheckRoute({ loaderData }: Route.ComponentProps) {
	return <PermissionCheck view={loaderData.view} />
}
