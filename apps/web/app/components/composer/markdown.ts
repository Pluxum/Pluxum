import {
	type Editor,
	Extension,
	type Extensions,
	type JSONContent,
	Mark,
	markInputRule,
	Node,
} from '@tiptap/core'
import { Heading, type Level } from '@tiptap/extension-heading'
import { Image } from '@tiptap/extension-image'
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table'
import { Markdown } from '@tiptap/markdown'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { StarterKit } from '@tiptap/starter-kit'

/**
 * Typing `**粗体**`, `~~删除~~` or `` `代码` `` turns into the format as soon as it is closed. The
 * stock rules only fire after a space or at the start of a line, which Chinese text rarely has in
 * the middle of a sentence; these fire anywhere, as Markdown itself would read the same text.
 * (`*斜体*` keeps the stock rule: a lone asterisk is too common in ordinary writing.)
 */
const InlineInputRules = Extension.create({
	name: 'inlineInputRules',
	addInputRules() {
		const { bold, strike, code } = this.editor.schema.marks
		return [
			...(bold ? [markInputRule({ find: /(?<![*\\])(\*\*([^*\s][^*]*)\*\*)$/, type: bold })] : []),
			...(strike ? [markInputRule({ find: /(?<![~\\])(~~([^~\s][^~]*)~~)$/, type: strike })] : []),
			...(code ? [markInputRule({ find: /(?<![`\\])(`([^`]+)`)$/, type: code })] : []),
		]
	},
})

/** Block or inline syntax that only means something as Markdown. */
const MARKDOWN_SIGNS = [
	/^#{1,6}\s+\S/m, // headings
	/^\s{0,3}(?:[-*+]|\d{1,9}[.)])\s+\S/m, // list items
	/^\s{0,3}>\s?/m, // quotes
	/^\s{0,3}(?:```|~~~)/m, // code fences
	/^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/m, // rules
	/^\s*\|?[^\n]*\|[^\n]*\n\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/m, // tables
	/\*\*[^*\n]+\*\*|~~[^~\n]+~~|`[^`\n]+`/, // bold, strike, inline code
	/!?\[[^\]\n]*\]\([^)\s]+\)/, // links and images
	/\|\|[^|\s][^|\n]*\|\||^:::(?:剧透|spoiler)/m, // spoilers
]

/**
 * Code (first group, left as it is), a task list's box, and a `<` that opens neither `<br>` nor an
 * address in angle brackets.
 */
const DROPPED_SYNTAX =
	/(^[ \t>]*(`{3,}|~{3,})[^]*?(?:\n[ \t>]*\2|$(?![^]))|(?<!`)(`+)(?!`)[^]*?(?<!`)\3(?!`))|^([\s>]*[-*+]\s+)\[([ x])\](?=\s)|(?<!\\)<(?!br\s*\/?>|[a-z][a-z\d+.-]*:[^\s<>]*>|[^\s<>@]+@[^\s<>]+>)/gim

/**
 * Markdown the editor can hold in full: it has no raw HTML, comments or task lists and would leave
 * those out without a word, `Array<T>` included. The forum shows them as typed, so they stay text.
 */
export function keepAsText(source: string): string {
	return source.replaceAll(
		DROPPED_SYNTAX,
		(match, code?: string, _fence?: string, _ticks?: string, item?: string, box?: string) =>
			code !== undefined ? match : item !== undefined ? `${item}\\[${box}\\]` : '&lt;',
	)
}

/**
 * Pasting Markdown source (from a text editor, a terminal, a `.md` file) inserts it formatted, as
 * if it had been typed. The browser hands such text over as plain text, which ProseMirror would
 * otherwise insert verbatim with every `##` left as characters. Rich HTML from a web page still
 * goes through the normal HTML paste; VS Code also offers HTML, but of the source as coloured
 * text, so its plain text wins. Inside a code block everything stays literal.
 */
const MarkdownPaste = Extension.create({
	name: 'markdownPaste',
	addProseMirrorPlugins() {
		const { editor } = this
		return [
			new Plugin({
				key: new PluginKey('markdownPaste'),
				props: {
					handlePaste: (view, event) => {
						const data = event.clipboardData
						if (data === null) return false
						if (view.state.selection.$from.parent.type.spec.code === true) return false
						const text = data.getData('text/plain')
						if (text.trim() === '') return false
						const fromCodeEditor = data.types.includes('vscode-editor-data')
						if (data.getData('text/html') !== '' && !fromCodeEditor) return false
						if (!MARKDOWN_SIGNS.some((sign) => sign.test(text))) return false
						return editor.commands.insertContent(keepAsText(text), { contentType: 'markdown' })
					},
				},
			}),
		]
	},
})

/** Files the forum serves itself; the only images a post shows (see forum-markdown). */
export const FORUM_FILE =
	/^\/api\/forum\/ext\/[a-z][a-z0-9-]{0,63}\/files\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/**
 * Images inside the text, as the renderer shows them. Pasted HTML brings in only images of forum
 * files; an outside picture would be saved as Markdown the forum then shows as plain text.
 */
const ForumImage = Image.extend({
	parseHTML() {
		return [
			{
				tag: 'img[src]',
				getAttrs: (element) => (FORUM_FILE.test(element.getAttribute('src') ?? '') ? null : false),
			},
		]
	},
}).configure({ inline: true, allowBase64: false })

/**
 * GFM tables. A Markdown cell holds one line of inline text, so a cell here holds paragraphs and
 * nothing else (lists or code blocks would have no way back to Markdown); a second paragraph or a
 * line break is saved as `<br>`. No column widths: Markdown has none to keep.
 */
const tableExtensions: Extensions = [
	Table.configure({ resizable: false }),
	TableRow,
	TableHeader.extend({ content: 'paragraph+' }),
	TableCell.extend({ content: 'paragraph+' }),
]

/** `||藏起来的字||`, as forum-markdown reads it. */
const SPOILER_INLINE = /^\|\|(?=[^|\s])([^\n]*?[^|\s])\|\|(?!\|)/
/** `:::剧透 标题` (or `:::spoiler`), the content, a line of `:::`. */
const SPOILER_BLOCK =
	/^:::(?:剧透|spoiler)(?:[ \t]+([^\n]*?))?[ \t]*\n([\s\S]*?)\n:::[ \t]*(?:\n+|$)/

declare module '@tiptap/core' {
	interface Commands<ReturnType> {
		spoiler: {
			/** Hides the selected text behind `||…||`, or shows it again. */
			toggleSpoiler: () => ReturnType
		}
		spoilerBlock: {
			/** Puts the selected blocks inside a `:::剧透` block, or takes them out. */
			toggleSpoilerBlock: () => ReturnType
		}
	}
}

/** Inline spoiler text: shown struck through with a tint in the editor, hidden in the post. */
const Spoiler = Mark.create({
	name: 'spoiler',
	parseHTML() {
		return [{ tag: 'span.spoiler' }]
	},
	renderHTML() {
		return ['span', { class: 'spoiler' }, 0]
	},
	markdownTokenName: 'spoiler',
	markdownTokenizer: {
		name: 'spoiler',
		level: 'inline',
		start: (src) => src.indexOf('||'),
		tokenize(src, tokens, lexer) {
			// The tail of `|||` is not an opening.
			if (tokens.at(-1)?.raw?.endsWith('|') === true) return undefined
			const match = SPOILER_INLINE.exec(src)
			if (!match) return undefined
			return { type: 'spoiler', raw: match[0], tokens: lexer.inlineTokens(match[1] ?? '') }
		},
	},
	parseMarkdown: (token, helpers) =>
		helpers.applyMark('spoiler', helpers.parseInline(token.tokens ?? [])),
	renderMarkdown: (node, helpers) => `||${helpers.renderChildren(node)}||`,
	addCommands() {
		return {
			toggleSpoiler:
				() =>
				({ commands }) =>
					commands.toggleMark(this.name),
		}
	},
})

/**
 * A spoiler block: its blocks behind a summary line. The title is kept as written in the source
 * (`:::剧透 标题`) and shown above the content; a block made here has none.
 */
const SpoilerBlock = Node.create({
	name: 'spoilerBlock',
	group: 'block',
	content: 'block+',
	defining: true,
	addAttributes() {
		return {
			title: {
				default: '',
				parseHTML: (element) => element.getAttribute('data-title') ?? '',
				renderHTML: (attributes) => ({ 'data-title': String(attributes.title ?? '') }),
			},
		}
	},
	parseHTML() {
		return [{ tag: 'div[data-spoiler-block]' }]
	},
	renderHTML({ HTMLAttributes }) {
		return ['div', { ...HTMLAttributes, 'data-spoiler-block': '', class: 'spoiler-block' }, 0]
	},
	markdownTokenName: 'spoilerBlock',
	markdownTokenizer: {
		name: 'spoilerBlock',
		level: 'block',
		start: (src) => src.match(/^:::/m)?.index ?? -1,
		tokenize(src, _tokens, lexer) {
			const match = SPOILER_BLOCK.exec(src)
			if (!match) return undefined
			return {
				type: 'spoilerBlock',
				raw: match[0],
				title: (match[1] ?? '').trim(),
				tokens: lexer.blockTokens(match[2] ?? ''),
			}
		},
	},
	parseMarkdown: (token, helpers) => {
		const parse = helpers.parseBlockChildren ?? helpers.parseChildren
		const title = typeof token.title === 'string' ? token.title : ''
		return helpers.createNode('spoilerBlock', { title }, parse(token.tokens ?? []))
	},
	renderMarkdown: (node: JSONContent, helpers) => {
		const title = typeof node.attrs?.title === 'string' ? node.attrs.title.trim() : ''
		const body = (node.content ?? [])
			.map((child, index) => helpers.renderChild?.(child, index) ?? helpers.renderChildren([child]))
			.join('\n\n')
		return `:::剧透${title === '' ? '' : ` ${title}`}\n${body}\n:::`
	},
	addCommands() {
		return {
			toggleSpoilerBlock:
				() =>
				({ commands }) =>
					commands.toggleWrap(this.name),
		}
	},
})

// Level 1 is the thread title; the renderer has no style below level 4.
const HEADING_LEVELS: Level[] = [2, 3, 4]

/**
 * Headings outside 2–4 become the nearest allowed level, as the renderer shows them (`#` as a level
 * 2 heading, `#####` as level 4), so a post keeps its look; Tiptap would make them paragraphs.
 */
const ForumHeading = Heading.extend({
	parseMarkdown(token, helpers) {
		const depth = typeof token.depth === 'number' ? token.depth : 1
		const level = Math.min(Math.max(depth, HEADING_LEVELS[0]), HEADING_LEVELS.at(-1)!)
		return helpers.createNode('heading', { level }, helpers.parseInline(token.tokens ?? []))
	},
})

/**
 * The editor's extensions for the forum's Markdown dialect (see forum-markdown): paragraphs, line
 * breaks, headings 2–4, bold, italic, strikethrough, inline code, code blocks, quotes, lists,
 * links, rules, tables, images of forum files and spoilers. Everything the renderer does not show as formatting stays switched off here,
 * so the editor cannot produce what a post would not display.
 *
 * Built per editor rather than shared: this is where formats contributed by other extensions
 * (mentions, attachments) will be added from what `/meta` reports.
 */
export function composerExtensions(): Extensions {
	return [
		StarterKit.configure({
			heading: false,
			// Markdown has no underline.
			underline: false,
			link: {
				// A click inside the editor places the cursor; it does not leave the page.
				openOnClick: false,
				defaultProtocol: 'https',
				// Keep the forum's safe URI policy without passing built-in schemes to `protocols`
				// (which makes `@tiptap/extension-link` re-register them in `linkifyjs` on every editor).
				isAllowedUri: (url) => {
					const trimmed = url.trim()
					if (trimmed === '') return false
					return /^(?:(?:https?|mailto):|\/(?!\/)|#|[^a-z]|[a-z0-9+.-]+(?:[^a-z0-9+.:-]|$))/i.test(
						trimmed,
					)
				},
				// What the forum core puts on rendered links, so the editor shows the same thing.
				HTMLAttributes: { rel: 'nofollow ugc noopener', target: null },
			},
		}),
		ForumHeading.configure({ levels: HEADING_LEVELS }),
		ForumImage,
		Spoiler,
		SpoilerBlock,
		...tableExtensions,
		InlineInputRules,
		MarkdownPaste,
		// The same parser options as the renderer: GFM, and a single newline is a line break.
		Markdown.configure({ markedOptions: { gfm: true, breaks: true } }),
	]
}

/**
 * The editor's content as Markdown. The serialiser can leave blank lines before the first block
 * (a table starts with one) or after the last (an empty paragraph at the end, for one); they mean
 * nothing in a post and are dropped.
 */
export function markdownOf(editor: Editor): string {
	return editor.getMarkdown().replace(/^\n+/, '').trimEnd()
}
