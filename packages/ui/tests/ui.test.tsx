import { setupI18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import {
	buildPageHref,
	Button,
	formatDateTime,
	pageWindow,
	PluxumUiProvider,
	TextInputField,
	Timestamp,
	type UseDraft,
	usePluxumUiTheme,
} from '../src/index'

const i18n = setupI18n({ locale: 'en', messages: { en: {} } })

function ThemeEcho() {
	const theme = usePluxumUiTheme()
	return (
		<Button data-testid="ui-btn" tone="primary" size="sm">
			theme:{theme}
		</Button>
	)
}

const shown = (iso: string) =>
	renderToStaticMarkup(
		<I18nProvider i18n={i18n}>
			<Timestamp iso={iso} />
		</I18nProvider>,
	)

describe('@pluxum/ui shared primitives', () => {
	it('formats timestamp titles in the injected time zone', () => {
		const iso = '2024-01-01T19:30:00Z'
		const html = renderToStaticMarkup(
			<I18nProvider i18n={i18n}>
				<PluxumUiProvider timeZone="UTC">
					<Timestamp iso={iso} />
				</PluxumUiProvider>
			</I18nProvider>,
		)
		expect(html).toContain(`title="${formatDateTime(iso, 'en', 'UTC')}"`)
	})

	it('calls something made since the clock last ticked new, not in the future', () => {
		vi.useFakeTimers({ now: Date.parse('2024-01-01T00:00:00Z') })
		expect(shown('2024-01-01T00:00:04Z')).toContain('>刚刚<')
		expect(shown('2024-01-01T00:00:30Z')).not.toContain('>刚刚<')
		vi.useRealTimers()
	})

	it('passes the draft key and initial text to the injected hook', () => {
		const useDraft = vi.fn<UseDraft>()
		renderToStaticMarkup(
			<I18nProvider i18n={i18n}>
				<PluxumUiProvider useDraft={useDraft}>
					<TextInputField name="title" label="Title" draftKey="topic" defaultValue="Hello" />
				</PluxumUiProvider>
			</I18nProvider>,
		)
		expect(useDraft).toHaveBeenCalledWith(expect.objectContaining({ key: 'topic', value: 'Hello' }))
	})

	it('preserves detail pagination when paging the list', () => {
		expect(buildPageHref('/topics/t/42', '?page=3', 2, 'cpage')).toBe('/topics/t/42?page=3&cpage=2')
	})

	it('keeps both ends and marks gaps around the current page', () => {
		expect(pageWindow(6, 12)).toEqual([1, 'gap', 4, 5, 6, 7, 8, 'gap', 12])
	})

	it('provides theme context and renders HeroUI Button cleanly', () => {
		const html = renderToStaticMarkup(
			<PluxumUiProvider theme="frost">
				<ThemeEcho />
			</PluxumUiProvider>,
		)
		expect(html).toContain('theme:frost')
		expect(html).toContain('button')
	})
})
