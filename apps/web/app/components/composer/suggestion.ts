// Shared TipTap suggestion extension factory for `@` mentions and `#` topics in the rich editor.
import { Extension, type Editor, type Range } from '@tiptap/core'
import { PluginKey } from '@tiptap/pm/state'
import { matchesKeyboardEvent } from '@tanstack/react-hotkeys'
import { Suggestion, type SuggestionKeyDownProps, type SuggestionProps } from '@tiptap/suggestion'
import type { I18n } from '@lingui/core'

export interface SuggestionExtensionConfig<T> {
	readonly name: string
	readonly char: string
	/** Matches a character immediately before `char` that suppresses the popup (e.g. email or URL). */
	readonly disallowBefore: RegExp
	readonly ariaLabel: (i18n: I18n) => string
	/** When set, shows an empty/loading message; when omitted, hides the popup while empty. */
	readonly emptyText?: (i18n: I18n, loading: boolean) => string
	readonly items: (query: string, signal: AbortSignal) => Promise<T[]>
	readonly renderItem: (
		item: T,
		i18n: I18n,
	) => Readonly<{
		primary: string
		primaryClassName?: string
		secondary: string
	}>
	readonly linkFor: (item: T) => Readonly<{ text: string; href: string }>
}

function insertLink(editor: Editor, range: Range, text: string, href: string) {
	editor
		.chain()
		.focus()
		.insertContentAt(range, [
			{
				type: 'text',
				text,
				marks: [{ type: 'link', attrs: { href } }],
			},
			{ type: 'text', text: ' ' },
		])
		.run()
}

function createPopup<T>(config: SuggestionExtensionConfig<T>, i18n: I18n) {
	let element: HTMLDivElement | null = null
	let unmount: (() => void) | null = null
	let items: T[] = []
	let active = 0
	let choose: ((item: T) => void) | null = null

	const draw = (loading: boolean) => {
		if (element === null) return
		element.replaceChildren()
		if (items.length === 0) {
			if (config.emptyText !== undefined) {
				const empty = document.createElement('p')
				empty.className = 'text-ink-weak px-3 py-2 text-meta'
				empty.textContent = config.emptyText(i18n, loading)
				element.append(empty)
			} else {
				element.hidden = true
			}
			return
		}
		if (config.emptyText === undefined) element.hidden = false
		items.forEach((item, index) => {
			const {
				primary,
				primaryClassName = 'min-w-0 truncate',
				secondary,
			} = config.renderItem(item, i18n)
			const option = document.createElement('div')
			option.setAttribute('role', 'option')
			option.setAttribute('aria-selected', String(index === active))
			option.className = `mx-1 flex cursor-pointer items-baseline gap-2 rounded-[2px] border-l-2 px-2.5 py-1.5 ${
				index === active
					? 'border-l-accent bg-selected text-ink-strong'
					: 'text-ink border-l-transparent'
			}`
			const name = document.createElement('span')
			name.className = primaryClassName
			name.textContent = primary
			const note = document.createElement('span')
			note.className = 'text-ink-weak shrink-0 text-meta'
			note.textContent = secondary
			option.append(name, note)
			// Keep the editor's selection: choosing must not blur it first.
			option.addEventListener('mousedown', (event) => event.preventDefault())
			option.addEventListener('mousemove', () => {
				if (active === index) return
				active = index
				draw(false)
			})
			option.addEventListener('click', () => choose?.(item))
			element?.append(option)
		})
	}

	const update = (props: SuggestionProps<T, T>) => {
		if (items !== props.items) active = 0
		items = props.items
		choose = (item) => props.command(item)
		draw(props.loading)
	}

	return {
		onStart: (props: SuggestionProps<T, T>) => {
			element = document.createElement('div')
			element.setAttribute('role', 'listbox')
			element.setAttribute('aria-label', config.ariaLabel(i18n))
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
				draw(false)
				return true
			}
			if (matchesKeyboardEvent(event, 'Enter') || matchesKeyboardEvent(event, 'Tab')) {
				const item = items[active]
				if (item !== undefined) choose?.(item)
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

/** Builds a TipTap extension with a keyboard/mouse listbox popup that inserts a link mark. */
export function createSuggestionExtension<T>(config: SuggestionExtensionConfig<T>) {
	return (i18n: I18n) =>
		Extension.create({
			name: config.name,
			addProseMirrorPlugins() {
				return [
					Suggestion<T, T>({
						editor: this.editor,
						pluginKey: new PluginKey(config.name),
						char: config.char,
						// Chinese text has no space before a mention or topic.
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
							return !config.disallowBefore.test(before)
						},
						items: ({ query, signal }) => config.items(query, signal),
						command: ({ editor, range, props }) => {
							const { text, href } = config.linkFor(props)
							insertLink(editor, range, text, href)
						},
						render: () => createPopup(config, i18n),
					}),
				]
			},
		})
}
