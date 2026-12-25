// The interface languages. Pure helpers (no Lingui import) so the server loader, the browser and
// the tests all read a request's language the same way. Catalogs live in app/locales/<id>.po.

import {
	DEFAULT_LOCALE,
	isLocaleId,
	LOCALES,
	localeFromHeaders,
	type LocaleId,
} from '@pluxum/domain'
import { formatPreferenceCookie } from './cookies'

export { DEFAULT_LOCALE, isLocaleId, LOCALES, type LocaleId }

/** Cookie that remembers the visitor's language, so server-rendered pages come out right first time. */
export const LOCALE_COOKIE = 'forum_locale'

/** The language the request asks for: its cookie, else its Accept-Language, else the default. */
export function localeFromRequest(request: Pick<Request, 'headers'>): LocaleId {
	return localeFromHeaders(request.headers, LOCALE_COOKIE)
}

export function localeCookie(id: LocaleId): string {
	return formatPreferenceCookie(LOCALE_COOKIE, id)
}
