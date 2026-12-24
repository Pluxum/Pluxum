import type { ThemeId } from '@pluxum/domain'

/**
 * The forum's colours for mail, which knows no CSS variables: the roles of the same names in
 * `apps/web/app/app.css` (a test holds the two together). Mail uses the site's default theme.
 */
export type MailColours = Readonly<{
	page: string
	panel: string
	control: string
	line: string
	weak: string
	text: string
	strong: string
	faint: string
	accent: string
}>

export const MAIL_THEMES: Readonly<Record<ThemeId, MailColours>> = {
	nord: {
		page: '#2e3440',
		panel: '#3b4252',
		control: '#434c5e',
		line: '#4c566a',
		weak: '#d8dee9',
		text: '#e5e9f0',
		strong: '#eceff4',
		faint: '#aab1bd',
		accent: '#88c0d0',
	},
	dusk: {
		page: '#0d0f13',
		panel: '#191c22',
		control: '#20242c',
		line: '#3a414d',
		weak: '#b8c0cc',
		text: '#cad1dc',
		strong: '#edf1f7',
		faint: '#808790',
		accent: '#6fc3de',
	},
	frost: {
		page: '#e7ecf2',
		panel: '#f8fafc',
		control: '#edf1f6',
		line: '#cbd5e1',
		weak: '#435169',
		text: '#2f3c55',
		strong: '#1b2535',
		faint: '#5c697e',
		accent: '#0e7490',
	},
	sand: {
		page: '#efe7d9',
		panel: '#faf6ec',
		control: '#f1e9da',
		line: '#d4c4aa',
		weak: '#554836',
		text: '#453a2a',
		strong: '#2a2115',
		faint: '#6f6453',
		accent: '#8a5a23',
	},
}

/** Told to mail clients, so those with a dark mode of their own leave the colours alone. */
export const MAIL_SCHEMES: Readonly<Record<ThemeId, 'dark' | 'light'>> = {
	nord: 'dark',
	dusk: 'dark',
	frost: 'light',
	sand: 'light',
}
