import { avatarUrlOf, defaultAvatarUrlOf } from '@pluxum/domain'
import type { ReplaceableComponentProps } from '@pluxum/sdk/web'
import { useRouteLoaderData } from 'react-router'

import type { loader as rootLoader } from '../../root'
import { Replaceable } from '../../lib/replaceable'
import { Avatar } from '@pluxum/ui'

function BuiltInUserAvatar({ user, size }: ReplaceableComponentProps['Avatar']) {
	const ghostUserId = useRouteLoaderData<typeof rootLoader>('root')?.meta?.ghostUserId
	if (ghostUserId != null && user.id === ghostUserId) {
		return <Avatar name={user.displayName} art={<GhostArt />} size={size} />
	}
	const uploaded = avatarUrlOf(user)
	const drawn = defaultAvatarUrlOf(user)
	return (
		<Avatar
			name={user.displayName}
			src={uploaded ?? drawn}
			// An uploaded picture that fails to load gives way to the default one, that to the monogram.
			art={
				uploaded !== undefined && drawn !== undefined ? (
					<img src={drawn} alt="" className="size-full" />
				) : undefined
			}
			size={size}
		/>
	)
}

/**
 * A user's avatar: the picture an extension attached to the user, or the one drawn for the account
 * when it was created. Ghost, which holds deleted accounts' posts, has a drawing of its own. An extension may
 * replace it (`Avatar`).
 */
export const UserAvatar = Replaceable('Avatar', BuiltInUserAvatar)

/**
 * A small ghost in the theme's colours: the strong text tone on the control background, eyes cut
 * from the background, cheeks in the accent.
 */
function GhostArt() {
	return (
		<svg viewBox="0 0 32 32" className="size-full" role="presentation">
			<g>
				<path
					fill="var(--c-text-strong)"
					d="M6.5 27.5V14a9.5 9.5 0 0 1 19 0v13.5q-1.58 -2.4 -3.17 0t-3.16 0t-3.17 0t-3.17 0t-3.16 0t-3.17 0Z"
				/>
				<ellipse cx="12.6" cy="14.2" rx="1.7" ry="2.3" fill="var(--c-control)" />
				<ellipse cx="19.4" cy="14.2" rx="1.7" ry="2.3" fill="var(--c-control)" />
				<ellipse cx="16" cy="19.4" rx="1.15" ry="1.35" fill="var(--c-control)" />
				<circle cx="10.2" cy="18" r="1.3" fill="var(--c-accent)" opacity="0.6" />
				<circle cx="21.8" cy="18" r="1.3" fill="var(--c-accent)" opacity="0.6" />
			</g>
		</svg>
	)
}
