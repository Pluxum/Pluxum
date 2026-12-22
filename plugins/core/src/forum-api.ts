import type { ForumService } from '@pluxum/sdk'
import type { ForumCorePlugin } from './index.ts'

/**
 * The methods plugins call on the `forum` service. The class keeps the rest (introspection, its
 * lifecycle and `ctx`) to itself; add a name here when a plugin needs one more.
 */
const METHODS = [
	'registerAnonymityPolicy',
	'protectThreads',
	'anonymousThreadIds',
	'scheduledPublication',
	'registerPermissionPolicy',
	'registerPermissions',
	'permissionGroups',
	'can',
	'permissionsOf',
	'explainPermission',
	'outranks',
	'roleList',
	'roleMemberCounts',
	'categoryScopedMemberCounts',
	'roleMembers',
	'categoryMembers',
	'roleDetails',
	'createRole',
	'updateRole',
	'deleteRole',
	'setRoleGrant',
	'setRoleGrantsBatch',
	'userPermissions',
	'userRoles',
	'assignRole',
	'unassignRole',
	'setUserGrant',
	'registerContentRenderer',
	'registerCache',
	'registerFollowGraph',
	'followingOf',
	'followsUser',
	'contentFormat',
	'previewBody',
	'registerEntityExtension',
	'registerDtoTransform',
	'publishBus',
	'waitBus',
	'registerUiSlots',
	'uiSlots',
	'runningExtensions',
	'registerFooterLinks',
	'registerPaletteCommands',
	'paletteCommandsFor',
	'site',
	'brandAsset',
	'brandAssetMeta',
	'setBrandAsset',
	'removeBrandAsset',
	'footer',
	'noteBodyMax',
	'streamFor',
	'adjustEngagement',
	'registerPostHook',
	'registerNotificationChannel',
	'registerUserRemoval',
	'deliverNotification',
	'registerSearchProvider',
	'searchAvailable',
	'search',
	'listIndexablePosts',
	'locatePost',
	'locateThread',
	'locateFloorPost',
	'threadCategorySlugs',
	'ensureUser',
	'findUserBySubject',
	'findUserSubject',
	'listGlobalAdminSubjects',
	'setContactEmail',
	'contactEmail',
	'renameUser',
	'removeUser',
	'findGhostId',
	'getUser',
	'findUserByHandle',
	'userActivityStats',
	'listEmailableUsers',
	'listPostsSince',
	'recentActivityForUser',
	'listRecentPublicPostsByUser',
	'postSnapshot',
	'openingPostIdOf',
	'postIdsByAuthor',
	'updateProfile',
	'getUserProfile',
	'principalOf',
	'listUsers',
	'grantRole',
	'listCategories',
	'createCategory',
	'updateCategory',
	'deleteCategory',
	'listRecentThreads',
	'categoryActivity',
	'getThreadSummaries',
	'activitySince',
	'threadActivitySince',
	'awaitActivity',
	'awaitThreadActivity',
	'communityPulse',
	'listThreads',
	'getThread',
	'listReplies',
	'getPostHistory',
	'locateFloor',
	'createThread',
	'updateThread',
	'deleteThread',
	'createPost',
	'updatePost',
	'deletePost',
] as const satisfies readonly (keyof ForumCorePlugin)[]

export type ForumApi = Pick<ForumCorePlugin, (typeof METHODS)[number]>

declare module '@pluxum/sdk' {
	interface Services {
		forum: ForumApi
	}
}

/** The `& ForumService` holds the core to what `@pluxum/sdk/forum` promises plugins from npm. */
export function forumApi(core: ForumCorePlugin): ForumApi & ForumService {
	const bound = METHODS.map((name) => {
		const method: (...args: never[]) => unknown = core[name]
		return [name, method.bind(core)] as const
	})
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- exactly the keys of ForumApi
	return Object.freeze(Object.fromEntries(bound)) as ForumApi
}
