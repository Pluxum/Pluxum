// The README in a package: read from the checked tarball, shown on the plugin's page.
import { open, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createMarkdownRenderer } from '@pluxum/core'
import sanitizeHtml from 'sanitize-html'

/** Characters kept of a README; the page links to the repository for the rest. */
export const README_MAX = 64 * 1024
/** Worst-case UTF-8 byte budget for `README_MAX + 1` code units plus an optional BOM. */
const README_READ_BYTES = (README_MAX + 1) * 4 + 4

/** Slices UTF-16 text without splitting a surrogate pair at the boundary. */
function sliceText(text: string, max: number): string {
	if (text.length <= max) return text
	const code = text.charCodeAt(max - 1)
	const end = code >= 0xd800 && code <= 0xdbff ? max - 1 : max
	return text.slice(0, end)
}

export interface PackageReadme {
	/** Markdown as published, one character over `README_MAX` when it was cut; empty without one. */
	readonly source: string
	/** Where the package is in its repository, `''` for the top; relative links start there. */
	readonly directory: string
}

export const NO_README: PackageReadme = { source: '', directory: '' }

/** What npm shows as the README, in the order it is preferred. */
const README_NAMES = ['readme.md', 'readme.markdown', 'readme']
const DIRECTORY = /^(?:[\w@-][\w@.-]*\/)*[\w@-][\w@.-]*$/

/** Reads the README of the package unpacked at `root`; `repository` is that field of its package.json. */
export async function readReadme(root: string, repository: unknown): Promise<PackageReadme> {
	const files = await readdir(root, { withFileTypes: true })
	const [file] = README_NAMES.flatMap((name) =>
		files.filter((entry) => entry.isFile() && entry.name.toLowerCase() === name),
	)
	if (!file) return NO_README
	const handle = await open(resolve(root, file.name), 'r')
	let text: string
	try {
		const buffer = Buffer.allocUnsafe(README_READ_BYTES)
		let offset = 0
		while (offset < buffer.byteLength) {
			// oxlint-disable-next-line no-await-in-loop -- bounded prefix read from one file handle
			const { bytesRead } = await handle.read(buffer, offset, buffer.byteLength - offset, null)
			if (bytesRead === 0) break
			offset += bytesRead
		}
		// Stream decode drops any incomplete trailing UTF-8 sequence when the file exceeded the cap.
		text = new TextDecoder('utf-8').decode(buffer.subarray(0, offset), {
			stream: offset === buffer.byteLength,
		})
	} finally {
		await handle.close()
	}
	const directory: unknown =
		typeof repository === 'object' && repository !== null
			? Reflect.get(repository, 'directory')
			: undefined
	return {
		// PostgreSQL refuses NUL in text.
		source: sliceText(text.replace(/^\uFEFF/, '').replaceAll('\0', ''), README_MAX + 1),
		directory: typeof directory === 'string' && DIRECTORY.test(directory) ? directory : '',
	}
}

/** Images come from the repository or GitHub's own uploads; other hosts would learn who reads. */
const IMAGE_HOSTS = new Set([
	'github.com',
	'raw.githubusercontent.com',
	'user-images.githubusercontent.com',
])

function parseUrl(href: string, base?: string): URL | null {
	return URL.canParse(href, base) ? new URL(href, base) : null
}

/** Turns the README's addresses, written for GitHub, into ones that work here. */
function addressesIn(repositoryUrl: string, directory: string) {
	const repository = parseUrl(repositoryUrl)
	const name = /^\/([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(repository?.pathname ?? '')?.[1]
	const onGitHub = repository?.hostname === 'github.com' && name !== undefined
	const at = (root: string, file: string, href: string): URL | null => {
		if (!onGitHub) return parseUrl(href)
		// `/docs` means the top of the repository, not of github.com.
		if (/^\/(?!\/)/.test(href)) return parseUrl(`.${href}`, root)
		return parseUrl(href, `${root}${directory === '' ? '' : `${directory}/`}${file}`)
	}
	return {
		link(href: string): string | null {
			const url = at(`https://github.com/${name}/blob/HEAD/`, 'README.md', href)
			return url && ['https:', 'http:', 'mailto:'].includes(url.protocol) ? url.href : null
		},
		image(src: string): string | null {
			const url = at(`https://raw.githubusercontent.com/${name}/HEAD/`, '', src)
			if (url?.protocol !== 'https:' || !IMAGE_HOSTS.has(url.hostname)) return null
			// The page of a file, not the file.
			if (url.hostname === 'github.com') {
				url.pathname = url.pathname.replace(/^(\/[^/]+\/[^/]+)\/blob\//, '$1/raw/')
			}
			return url.href
		},
	}
}

const toMarkup = createMarkdownRenderer({ gfm: true })

/** An alignment or size attribute, when it is one of those that make sense. */
const kept = (name: string, value: string | undefined, pattern: RegExp): sanitizeHtml.Attributes =>
	value !== undefined && pattern.test(value) ? { [name]: value } : {}

const cell = (tagName: string, { align }: sanitizeHtml.Attributes): sanitizeHtml.Tag => ({
	tagName,
	attribs: kept('align', align, /^(?:left|center|right)$/),
})

const TAGS = [
	'p br hr h2 h3 h4 blockquote pre ul ol li',
	'table thead tbody tr th td details summary',
	'strong em del code kbd sub sup a img input span',
].flatMap((line) => line.split(' '))

/** The README as safe HTML; `null` when there is nothing to show. */
export function renderReadme(readme: PackageReadme, repositoryUrl: string): string | null {
	const addresses = addressesIn(repositoryUrl, readme.directory)
	const html = sanitizeHtml(toMarkup(sliceText(readme.source, README_MAX)), {
		allowedTags: TAGS,
		allowedAttributes: {
			a: ['href', 'rel', 'target'],
			ol: ['start'],
			th: ['align'],
			td: ['align'],
			img: ['src', 'alt', 'width', 'height', 'loading', 'decoding', 'referrerpolicy'],
			input: ['type', 'checked', 'disabled'],
		},
		allowedSchemes: ['http', 'https', 'mailto'],
		allowProtocolRelative: false,
		transformTags: {
			// The page has its own title, and post content has three levels of heading.
			h1: 'h2',
			h2: 'h3',
			h3: 'h4',
			h5: 'h4',
			h6: 'h4',
			b: 'strong',
			i: 'em',
			s: 'del',
			th: cell,
			td: cell,
			a: (tagName, { href }): sanitizeHtml.Tag => {
				const url = href === undefined ? null : addresses.link(href)
				if (url === null) return { tagName: 'span', attribs: {} }
				return {
					tagName,
					attribs: { href: url, target: '_blank', rel: 'nofollow ugc noopener' },
				}
			},
			img: (tagName, { src, alt = '', width, height }): sanitizeHtml.Tag => {
				const url = src === undefined ? null : addresses.image(src)
				// Badges, mostly: their words say as much.
				if (url === null) return { tagName: 'span', attribs: {}, text: alt }
				return {
					tagName,
					attribs: {
						src: url,
						alt,
						...kept('width', width, /^\d{1,4}$/),
						...kept('height', height, /^\d{1,4}$/),
						loading: 'lazy',
						decoding: 'async',
						referrerpolicy: 'no-referrer',
					},
				}
			},
			// Task lists; nothing to press.
			input: (_, { type, checked }) =>
				type === 'checkbox'
					? {
							tagName: 'input',
							attribs: { type, disabled: '', ...(checked === undefined ? {} : { checked: '' }) },
						}
					: { tagName: 'span', attribs: {} },
		},
	}).trim()
	return html === '' ? null : html
}
