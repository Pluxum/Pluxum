// `composer.editor` contribution of forum-mentions. Loaded only together with the rich editor.
import { isRecord } from '@pluxum/domain'
import { t } from '@lingui/core/macro'

import { createSuggestionExtension } from '../../components/composer/suggestion'
import type { ComposerEditorExtension } from '../slots'

const EXT_ID = 'forum-mentions'

type Person = Readonly<{ id: string; handle: string; displayName: string }>

function isPerson(value: unknown): value is Person {
	return (
		isRecord(value) &&
		typeof value.id === 'string' &&
		typeof value.handle === 'string' &&
		typeof value.displayName === 'string'
	)
}

/** People matching `query`, from forum-mentions; an empty list when it cannot answer. */
async function suggest(query: string, signal: AbortSignal): Promise<Person[]> {
	try {
		const response = await fetch(
			`/api/forum/ext/${EXT_ID}/suggest?q=${encodeURIComponent(query)}`,
			{ headers: { accept: 'application/json' }, signal },
		)
		if (!response.ok) return []
		const body: unknown = await response.json()
		const items = isRecord(body) && Array.isArray(body.items) ? body.items : []
		return items.filter(isPerson)
	} catch {
		return []
	}
}

/** A letter, digit or address character right before `@`: an email address, not a mention. */
const ADDRESS_CHAR = /[\w.%+-]$/u

const Mentions = createSuggestionExtension<Person>({
	name: 'forumMentions',
	char: '@',
	disallowBefore: ADDRESS_CHAR,
	ariaLabel: (i18n) => t(i18n)`提到的人`,
	emptyText: (i18n, loading) => (loading ? t(i18n)`查找中…` : t(i18n)`没有找到这个人`),
	items: suggest,
	renderItem: (person) => ({
		primary: person.displayName,
		secondary: `@${person.handle}`,
	}),
	linkFor: (person) => ({
		text: `@${person.displayName}`,
		href: `/u/${person.handle}`,
	}),
})

export const mentionsEditor: ComposerEditorExtension = { extensions: (i18n) => [Mentions(i18n)] }
