// `composer.editor` contribution of forum-tags. Loaded only together with the rich editor.
import { isTagName, tagKey, tagPath } from '@pluxum/domain'
import { t } from '@lingui/core/macro'

import { createSuggestionExtension } from '../../components/composer/suggestion'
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

/** A letter, digit or URL character right before `#`: a link's fragment, not a topic. */
const URL_CHAR = /[\w&#/=?]$/u

const Tags = createSuggestionExtension<Choice>({
	name: 'forumTags',
	char: '#',
	disallowBefore: URL_CHAR,
	ariaLabel: (i18n) => t(i18n)`话题`,
	items: choicesFor,
	renderItem: (choice, i18n) => {
		const threads = choice.threads
		return {
			primary: `#${choice.name}#`,
			primaryClassName: 'min-w-0 flex-1 truncate',
			secondary: threads === null ? t(i18n)`新话题` : t(i18n)`${threads} 帖`,
		}
	},
	linkFor: (choice) => ({
		text: `#${choice.name}#`,
		href: tagPath(choice.name),
	}),
})

export const tagsEditor: ComposerEditorExtension = { extensions: (i18n) => [Tags(i18n)] }
