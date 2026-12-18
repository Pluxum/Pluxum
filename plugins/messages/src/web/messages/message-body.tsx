const URL_MATCH = /https?:\/\/[\x21-\x7e]+/g
const TRAILING_PUNCT = /[.,;:!?'"`<>]+$/

function splitTrailing(raw: string): { url: string; trailing: string } {
	let url = raw
	let trailing = ''
	while (url.length > 0) {
		const tailMatch = TRAILING_PUNCT.exec(url)
		if (tailMatch !== null) {
			trailing = tailMatch[0] + trailing
			url = url.slice(0, -tailMatch[0].length)
			continue
		}
		const last = url.at(-1)
		if (last === ')' || last === ']') {
			const openChar = last === ')' ? '(' : '['
			let depth = 0
			for (const ch of url) {
				if (ch === openChar) depth += 1
				else if (ch === last) depth -= 1
			}
			// Keep balanced closing brackets inside URLs (e.g. Wikipedia links), strip excess.
			if (depth < 0) {
				trailing = last + trailing
				url = url.slice(0, -1)
				continue
			}
		}
		break
	}
	return { url, trailing }
}

/** A message's text as written, with web addresses as links. */
export function MessageBody({ text }: { text: string }) {
	const parts: { key: number; kind: 'text' | 'url'; value: string }[] = []
	let lastIndex = 0
	let key = 0
	for (const match of text.matchAll(URL_MATCH)) {
		const start = match.index
		if (start > lastIndex) {
			parts.push({ key: key++, kind: 'text', value: text.slice(lastIndex, start) })
		}
		const { url, trailing } = splitTrailing(match[0])
		if (url !== '') {
			parts.push({ key: key++, kind: 'url', value: url })
			if (trailing !== '') parts.push({ key: key++, kind: 'text', value: trailing })
		} else {
			parts.push({ key: key++, kind: 'text', value: match[0] })
		}
		lastIndex = start + match[0].length
	}
	if (lastIndex < text.length) {
		parts.push({ key: key++, kind: 'text', value: text.slice(lastIndex) })
	}

	return (
		<>
			{parts.map((part) =>
				part.kind === 'url' ? (
					<a
						key={part.key}
						href={part.value}
						target="_blank"
						rel="noopener noreferrer nofollow ugc"
						className="underline underline-offset-2 break-all"
					>
						{part.value}
					</a>
				) : (
					part.value
				),
			)}
		</>
	)
}
