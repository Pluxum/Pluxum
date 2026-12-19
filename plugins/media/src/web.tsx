// Frontend entry of @pluxum/media: attachment cards under posts, the composer's upload
// button and the avatar editor on profiles. The host mounts them only while `/meta` lists
// forum-attachments.
import { defineWebPlugins } from '@pluxum/sdk/web'

import { AttachmentsFooter } from './attachments/web/attachments/attachments.tsx'
import { AvatarEditor } from './attachments/web/attachments/avatar.tsx'
import { UploadButton } from './attachments/web/attachments/upload.tsx'

export const webPlugins = defineWebPlugins({
	'forum-attachments': {
		slots: {
			'post.footer': AttachmentsFooter,
			'composer.toolbar': UploadButton,
			'user.profile.tabs': AvatarEditor,
		},
	},
})
