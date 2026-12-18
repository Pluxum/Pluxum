// The editor pieces `@pluxum/sdk/web` lends a plugin's `editor` entry. Reached only through
// `webHostBridge.loadEditorHost`, a dynamic import, so Tiptap's suggestion code stays with the editor.
import type { I18n } from '@lingui/core'
import type { SuggestionExtensionConfig, WebPluginEditorHost } from '@pluxum/sdk/web'

import { createSuggestionExtension } from './suggestion'

export const editorHost: WebPluginEditorHost = Object.freeze({
	createSuggestionExtension: <T>(config: SuggestionExtensionConfig<T>) => {
		const build = createSuggestionExtension(config)
		return (i18n: I18n) => [build(i18n)]
	},
})
