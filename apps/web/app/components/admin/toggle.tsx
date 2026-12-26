/** An on/off switch. */
export function Toggle({
	on,
	label,
	id,
	title,
	disabled = false,
	onChange,
}: {
	on: boolean
	label: string
	id?: string
	title?: string
	disabled?: boolean
	onChange: (next: boolean) => void
}) {
	return (
		<button
			id={id}
			type="button"
			role="switch"
			aria-checked={on}
			aria-label={label}
			title={title}
			disabled={disabled}
			onClick={() => onChange(!on)}
			className={`relative h-5 w-9 shrink-0 cursor-pointer rounded-full border transition-colors disabled:cursor-default disabled:opacity-45 ${
				on ? 'border-accent bg-accent' : 'border-line bg-page'
			}`}
		>
			<span
				aria-hidden
				className={`absolute top-[2px] size-3.5 rounded-full transition-[left] ${
					on ? 'bg-page left-[18px]' : 'bg-ink-faint left-[2px]'
				}`}
			/>
		</button>
	)
}
