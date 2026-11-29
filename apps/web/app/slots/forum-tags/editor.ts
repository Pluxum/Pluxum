// `composer.editor` contribution of forum-tags. Loaded only together with the rich editor.
import { isTagName, tagKey, tagPath } from '@pluxum/domain'
import { Extension, type Editor, type Range } from '@tiptap/core'
import { PluginKey } from '@tiptap/pm/state'
import { matchesKeyboardEvent } from '@tanstack/react-hotkeys'
import { Suggestion, type SuggestionKeyDownProps, type SuggestionProps } from '@tiptap/suggestion'
import type { I18n } from '@lingui/core'
import { t } from '@lingui/core/macro'

import { tagSummariesOf, type TagSummary } from '../../lib/tags'
import type { ComposerEditorExtension } from '../slots'

const EXT_ID = 'forum-tags'

/** A topic to offer: a known one with its count, or the typed name as a new one (`threads` null). */
type Choice = Readonly<{ name: string; threads: number | null }>

/** Topics matching `query`, from forum-tags; an empty list when it cannot answer. */
async function suggest(query: string, signal: AbortSignal): Promise<TagSummary[]> {
	try {
		const response = await fetch(
			`/api/forum/ext/${EXT_ID}/suggest?q=${encodeURIComponent(query)}`,
			{
				headers: { accept: 'application/json' },
				signal,
			},
		)
		return response.ok ? tagSummariesOf(await response.json()) : []
	} catch {
		return []
	}
}

/** Known topics for what was typed after `#`, and the typed name itself when it is new. */
async function choicesFor(query: string, signal: AbortSignal): Promise<Choice[]> {
	// Nothing typed yet: no popup, so `#` then Enter or a space behaves as plain text.
	if (query === '') return []
	const known: Choice[] = await suggest(query, signal)
	const typed = isTagName(query) && !known.some((tag) => tagKey(tag.name) === tagKey(query))
	return typed ? [...known, { name: query, threads: null }] : known
}

/** Writes the choice as a topic link, which Markdown keeps as `[#话题#](/tags/话题)`. */
function insertTag(editor: Editor, range: Range, choice: Choice) {
	editor
		.chain()
		.focus()
		.insertContentAt(range, [
			{
				type: 'text',
				text: `#${choice.name}#`,
				marks: [{ type: 'link', attrs: { href: tagPath(choice.name) } }],
			},
			{ type: 'text', text: ' ' },
		])
		.run()
}

/** The popup: a listbox of topics, driven by the suggestion plugin's keys and the mouse. */
function popup(i18n: I18n) {
	let element: HTMLDivElement | null = null
	let unmount: (() => void) | null = null
	let items: Choice[] = []
	let active = 0
	let choose: ((choice: Choice) => void) | null = null

	const draw = () => {
		if (element === null) return
		element.replaceChildren()
		element.hidden = items.length === 0
		items.forEach((choice, index) => {
			const option = document.createElement('div')
			option.setAttribute('role', 'option')
			option.setAttribute('aria-selected', String(index === active))
			option.className = `mx-1 flex cursor-pointer items-baseline gap-2 rounded-[2px] border-l-2 px-2.5 py-1.5 ${
				index === active
					? 'border-l-accent bg-selected text-ink-strong'
					: 'text-ink border-l-transparent'
			}`
			const name = document.createElement('span')
			name.className = 'min-w-0 flex-1 truncate'
			name.textContent = `#${choice.name}#`
			const note = document.createElement('span')
			note.className = 'text-ink-weak shrink-0 text-meta'
			const threads = choice.threads
			note.textContent = threads === null ? t(i18n)`新话题` : t(i18n)`${threads} 帖`
			option.append(name, note)
			// Keep the editor's selection: choosing must not blur it first.
			option.addEventListener('mousedown', (event) => event.preventDefault())
			option.addEventListener('mousemove', () => {
				if (active === index) return
				active = index
				draw()
			})
			option.addEventListener('click', () => choose?.(choice))
			element?.append(option)
		})
	}

	const update = (props: SuggestionProps<Choice, Choice>) => {
		if (items !== props.items) active = 0
		items = props.items
		choose = (choice) => props.command(choice)
		draw()
	}

	return {
		onStart: (props: SuggestionProps<Choice, Choice>) => {
			element = document.createElement('div')
			element.setAttribute('role', 'listbox')
			element.setAttribute('aria-label', t(i18n)`话题`)
			element.className =
				'border-line bg-panel shadow-overlay z-50 w-64 max-w-[calc(100vw-1rem)] rounded-[2px] border py-1'
			element.style.position = 'absolute'
			document.body.append(element)
			unmount = props.mount(element)
			update(props)
		},
		onUpdate: update,
		onKeyDown: ({ event }: SuggestionKeyDownProps) => {
			if (items.length === 0) return false
			const down = matchesKeyboardEvent(event, 'ArrowDown')
			if (down || matchesKeyboardEvent(event, 'ArrowUp')) {
				const step = down ? 1 : -1
				active = (active + step + items.length) % items.length
				draw()
				return true
			}
			if (matchesKeyboardEvent(event, 'Enter') || matchesKeyboardEvent(event, 'Tab')) {
				const choice = items[active]
				if (choice !== undefined) choose?.(choice)
				return true
			}
			return false
		},
		onExit: () => {
			unmount?.()
			unmount = null
			element?.remove()
			element = null
			items = []
		},
	}
}

/** A letter, digit or URL character right before `#`: a link's fragment, not a topic. */
const URL_CHAR = /[\w&#/=?]$/u

const Tags = (i18n: I18n) =>
	Extension.create({
		name: 'forumTags',
		addProseMirrorPlugins() {
			return [
				Suggestion<Choice, Choice>({
					editor: this.editor,
					pluginKey: new PluginKey('forumTags'),
					char: '#',
					// Chinese text has no space before a topic.
					allowedPrefixes: null,
					debounce: 150,
					allow: ({ state, range }) => {
						const $from = state.doc.resolve(range.from)
						if ($from.parent.type.spec.code === true) return false
						if (
							$from.marks().some((mark) => mark.type.name === 'code' || mark.type.name === 'link')
						) {
							return false
						}
						const before = state.doc.textBetween(Math.max(0, range.from - 1), range.from)
						return !URL_CHAR.test(before)
					},
					items: ({ query, signal }) => choicesFor(query, signal),
					command: ({ editor, range, props }) => insertTag(editor, range, props),
					render: () => popup(i18n),
				}),
			]
		},
	})

export const tagsEditor: ComposerEditorExtension = { extensions: (i18n) => [Tags(i18n)] }
