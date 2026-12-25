import {
	isFooterIcon,
	pruneLocalizedStrings,
	sanitizeLocalizedStrings,
	type FooterIcon,
	type FooterLinkDto,
	type FooterLinksDto,
	type LocalizedStrings,
} from '@pluxum/domain'
import type { FooterLinkContribution } from '@pluxum/sdk'
import { CONTRIBUTION_ID } from './policies.ts'

export const FOOTER_LABEL_MAX = 40
export const FOOTER_GROUP_MAX = 20
export const FOOTER_LINKS_MAX = 20
export const FOOTER_NOTE_MAX = 120
export const FOOTER_NOTES_MAX = 6

/**
 * A forum path, an http(s) URL, or a safe contact URI (`mailto:`, `tel:`, `sms:`);
 * anything else (`javascript:`, `data:`, `//host`, empty targets) is refused.
 */
export function isFooterHref(href: unknown): href is string {
	if (typeof href !== 'string' || href.length === 0 || href.length > 2000) return false
	if (href.startsWith('/')) return !href.startsWith('//') && !href.startsWith('/\\')
	try {
		const url = new URL(href)
		if (url.protocol === 'https:' || url.protocol === 'http:') return true
		const target = url.pathname.trim()
		if (url.protocol === 'mailto:') return target.length > 0 && target.includes('@')
		if (url.protocol === 'tel:' || url.protocol === 'sms:') return target.length > 0
		return false
	} catch {
		return false
	}
}

export function checkContributorText(
	kind: string,
	id: string,
	what: string,
	value: unknown,
	max: number,
): string {
	if (typeof value !== 'string' || value.trim() === '' || Array.from(value).length > max) {
		throw new TypeError(`${kind} contributor "${id}" has an invalid ${what}: ${String(value)}`)
	}
	return value.trim()
}

function cleanI18n(
	id: string,
	what: string,
	raw: LocalizedStrings | undefined,
	max: number,
): LocalizedStrings | undefined {
	if (raw === undefined) return undefined
	const cleaned = sanitizeLocalizedStrings(raw, max)
	if (cleaned === null) {
		throw new TypeError(`Footer contributor "${id}" has an invalid ${what}`)
	}
	return pruneLocalizedStrings(cleaned)
}

function checkLink(id: string, link: FooterLinkDto): FooterLinkDto {
	const label = checkContributorText('Footer', id, 'link label', link.label, FOOTER_LABEL_MAX)
	if (!isFooterHref(link.href)) {
		throw new TypeError(`Footer contributor "${id}" has an invalid link: ${String(link.href)}`)
	}
	const labelI18n = cleanI18n(id, 'link labelI18n', link.labelI18n, FOOTER_LABEL_MAX)
	return labelI18n === undefined
		? { label, href: link.href }
		: { label, labelI18n, href: link.href }
}

function cleanNotesI18n(
	raw: Readonly<Record<string, readonly string[]>> | undefined,
	count: number,
): Readonly<Record<string, readonly string[]>> | undefined {
	if (raw === undefined || count === 0) return undefined
	const out: Record<string, string[]> = {}
	for (const [locale, list] of Object.entries(raw)) {
		if (!Array.isArray(list)) continue
		const trimmed = list
			.slice(0, count)
			.map((value) => (typeof value === 'string' ? value.trim().slice(0, FOOTER_NOTE_MAX) : ''))
		if (trimmed.some((value) => value !== '')) out[locale] = trimmed
	}
	return Object.keys(out).length > 0 ? out : undefined
}

/**
 * Footer links of running plugins. Stopping a contributor withdraws its links. `list()` merges
 * them: columns by title in registration order, icon links without repeating an href.
 */
export class FooterLinkRegistry {
	private readonly entries = new Map<string, FooterLinkContribution>()

	register(contribution: FooterLinkContribution): () => void {
		const {
			id,
			group,
			groupI18n,
			links = [],
			icons = [],
			notes = [],
			notesI18n,
			siteLinks = false,
		} = contribution
		if (typeof id !== 'string' || !CONTRIBUTION_ID.test(id)) {
			throw new TypeError(`Invalid footer contributor ID: ${id}`)
		}
		if (links.length + icons.length + notes.length === 0 && !siteLinks) {
			throw new TypeError(
				`Footer contributor "${id}" must give at least one link, note or the site links`,
			)
		}
		if (notes.length > FOOTER_NOTES_MAX) {
			throw new TypeError(`Footer contributor "${id}" gives more than ${FOOTER_NOTES_MAX} notes`)
		}
		const cleanedNotes = notes.map((note) =>
			checkContributorText('Footer', id, 'note', note, FOOTER_NOTE_MAX),
		)
		if (links.length + icons.length > FOOTER_LINKS_MAX) {
			throw new TypeError(`Footer contributor "${id}" gives more than ${FOOTER_LINKS_MAX} links`)
		}
		if (links.length > 0) checkContributorText('Footer', id, 'group title', group, FOOTER_GROUP_MAX)
		const cleanedLinks = links.map((link) => checkLink(id, link))
		const cleanedIcons = icons.map((link) => {
			const checked = checkLink(id, link)
			if (!isFooterIcon(link.icon)) {
				throw new TypeError(
					`Footer contributor "${id}" names an unknown icon: ${String(link.icon)}`,
				)
			}
			return { ...checked, icon: link.icon }
		})
		const cleanedGroupI18n = cleanI18n(id, 'groupI18n', groupI18n, FOOTER_GROUP_MAX)
		const cleanedNotesI18n = cleanNotesI18n(notesI18n, cleanedNotes.length)
		if (this.entries.has(id)) throw new Error(`Footer links of "${id}" are already registered`)
		// Keep a copy, so a contributor changing its arrays later cannot bypass the checks.
		const stored: FooterLinkContribution = {
			id,
			group: group?.trim(),
			...(cleanedGroupI18n === undefined ? {} : { groupI18n: cleanedGroupI18n }),
			links: cleanedLinks,
			icons: cleanedIcons,
			notes: cleanedNotes,
			...(cleanedNotesI18n === undefined ? {} : { notesI18n: cleanedNotesI18n }),
			siteLinks,
		}
		this.entries.set(id, stored)
		return () => {
			if (this.entries.get(id) === stored) this.entries.delete(id)
		}
	}

	/**
	 * The registered links: contributors naming the same column title share it, and a repeated icon
	 * href is dropped.
	 */
	list(): FooterLinksDto {
		const groups: Array<{ title: string; titleI18n?: LocalizedStrings; links: FooterLinkDto[] }> =
			[]
		const icons: Array<FooterLinkDto & { icon: FooterIcon }> = []
		for (const entry of this.entries.values()) {
			if (entry.group !== undefined && (entry.links?.length ?? 0) > 0) {
				let column = groups.find((existing) => existing.title === entry.group)
				if (column === undefined) {
					column = {
						title: entry.group,
						...(entry.groupI18n === undefined ? {} : { titleI18n: { ...entry.groupI18n } }),
						links: [],
					}
					groups.push(column)
				} else if (entry.groupI18n !== undefined) {
					column.titleI18n = { ...entry.groupI18n, ...column.titleI18n }
				}
				column.links.push(...(entry.links ?? []))
			}
			for (const icon of entry.icons ?? []) {
				if (!icons.some((existing) => existing.href === icon.href)) icons.push(icon)
			}
		}
		return { groups, icons }
	}

	/** Whether any contributor asked for the built-in "站内" column. */
	siteLinks(): boolean {
		return [...this.entries.values()].some((entry) => entry.siteLinks === true)
	}

	/** The registered notes, without repeats. */
	notes(): string[] {
		const notes: string[] = []
		for (const entry of this.entries.values()) {
			for (const note of entry.notes ?? []) if (!notes.includes(note)) notes.push(note)
		}
		return notes
	}

	/** Per-locale overrides aligned with `notes()`. */
	notesI18n(): Readonly<Record<string, readonly string[]>> | undefined {
		const mergedNotes: string[] = []
		const byLocale: Record<string, string[]> = {}
		for (const entry of this.entries.values()) {
			for (const [index, note] of (entry.notes ?? []).entries()) {
				if (mergedNotes.includes(note)) continue
				const targetIndex = mergedNotes.length
				mergedNotes.push(note)
				if (entry.notesI18n === undefined) continue
				for (const [locale, list] of Object.entries(entry.notesI18n)) {
					const localized = list[index]?.trim()
					if (localized === undefined || localized === '') continue
					byLocale[locale] ??= []
					byLocale[locale][targetIndex] = localized
				}
			}
		}
		const out: Record<string, string[]> = {}
		for (const [locale, list] of Object.entries(byLocale)) {
			out[locale] = mergedNotes.map((_note, index) => list[index] ?? '')
		}
		return Object.keys(out).length > 0 ? out : undefined
	}
}
