import { DEFAULT_LOCALE, LOCALE_IDS } from '../domain/src/locales.ts'

// The host owns extraction and catalogs; standalone UI builds only compile macros.
export default {
	sourceLocale: DEFAULT_LOCALE,
	locales: [...LOCALE_IDS],
}
