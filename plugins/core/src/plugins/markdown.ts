import { definePlugin } from '@pluxum/sdk'
import { renderMarkdown } from './markdown-render.ts'

export { createMarkdownRenderer, renderMarkdown } from './markdown-render.ts'

export const MARKDOWN_RENDERER_ID = 'forum-markdown.marked'

/**
 * Renders posts as Markdown by contributing the forum's content renderer. Stopping this plugin
 * turns every post back into plain text; nothing is stored, so starting it again restores them.
 */
export class ForumMarkdownPlugin extends definePlugin({
	id: 'markdown',
	inject: ['forum'],
}) {
	override setup(): void {
		this.ctx.onDispose(
			this.forum.registerContentRenderer({
				id: MARKDOWN_RENDERER_ID,
				format: 'markdown',
				render: renderMarkdown,
			}),
		)
	}
}
