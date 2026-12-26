// A setting that names some boards, picked by their names instead of typing slugs.

import { useLingui } from '@lingui/react/macro'

export interface BoardChoice {
	readonly slug: string
	readonly name: string
}

/** For a field stored as a list of slugs, or as `a,b` when the stored value is a string. */
export function BoardField({
	boards,
	format,
	label,
	value,
	disabled,
	onChange,
}: {
	boards: readonly BoardChoice[]
	format: 'list' | 'comma'
	label: string
	value: unknown
	disabled: boolean
	onChange: (value: unknown) => void
}) {
	const { t } = useLingui()
	const picked = (
		Array.isArray(value) ? value.map(String) : typeof value === 'string' ? value.split(/[,，]/) : []
	)
		.map((slug) => slug.trim().toLowerCase())
		.filter(Boolean)
	// A slug whose board is gone stays on the list, so it can be taken off.
	const gone = picked.filter((slug) => !boards.some((board) => board.slug === slug))
	const choices = [...boards, ...gone.map((slug) => ({ slug, name: `/${slug}` }))]
	const pick = (slug: string, on: boolean) => {
		const next = on ? [...picked, slug] : picked.filter((other) => other !== slug)
		onChange(format === 'list' ? next : next.join(','))
	}
	return (
		<fieldset className="flex flex-col gap-2">
			<legend className="label mb-1">{label}</legend>
			{choices.length === 0 && <p className="text-ink-faint text-meta">{t`暂无版块`}</p>}
			<div className="flex flex-wrap gap-x-5 gap-y-2">
				{choices.map((board) => (
					<label
						key={board.slug}
						className="text-ink-strong flex cursor-pointer items-center gap-2 text-ui select-none"
					>
						<input
							type="checkbox"
							checked={picked.includes(board.slug)}
							disabled={disabled}
							onChange={(event) => pick(board.slug, event.currentTarget.checked)}
							className="size-3.5 accent-[var(--c-accent)]"
						/>
						{board.name}
					</label>
				))}
			</div>
		</fieldset>
	)
}
