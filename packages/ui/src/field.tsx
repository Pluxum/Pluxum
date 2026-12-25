import { Description, Input, Label, TextField } from '@heroui/react'
import { ChevronDown, Eye, EyeOff } from 'lucide-react'
import { useContext, useEffect, useRef, useState, type ComponentProps } from 'react'
import { useLingui } from '@lingui/react/macro'

import { PluxumUiContext } from './context.ts'

type FieldBase = {
	name: string
	label: string
	/** Help text under the field. */
	hint?: string
	required?: boolean
	maxLength?: number
	defaultValue?: string
	placeholder?: string
	autoFocus?: boolean
	className?: string
}

export function TextInputField({
	name,
	label,
	hint,
	required,
	maxLength,
	defaultValue,
	placeholder,
	autoFocus,
	className,
	pattern,
	type,
	autoComplete,
	minLength,
	draftKey,
	onValueChange,
}: FieldBase & {
	pattern?: string
	type?: 'text' | 'email' | 'password'
	autoComplete?: string
	minLength?: number
	/** Keeps the text as a draft under this key (Pluxum Drafts), restored when the field opens again. */
	draftKey?: string
	onValueChange?: (value: string) => void
}) {
	const { t } = useLingui()
	const [value, setValue] = useState(defaultValue ?? '')
	const [showPassword, setShowPassword] = useState(false)
	const latest = useRef(value)
	const onValueChangeRef = useRef(onValueChange)
	useEffect(() => {
		onValueChangeRef.current = onValueChange
	}, [onValueChange])
	useEffect(() => {
		if (latest.current === value) return
		latest.current = value
		onValueChangeRef.current?.(value)
	}, [value])
	const box = useRef<HTMLDivElement>(null)
	// A field that keeps a draft is controlled, and its state starts empty on the server and in the
	// browser alike: text typed into the server-rendered input before hydration is adopted, not wiped
	// by the first render after it.
	useEffect(() => {
		if (draftKey === undefined) return
		const typed = box.current?.querySelector('input')?.value
		if (typed !== undefined && typed !== latest.current) setValue(typed)
		// Only what is there when the field mounts; later typing goes through `onChange`.
		// oxlint-disable-next-line react-hooks/exhaustive-deps, react/exhaustive-effect-dependencies -- once, on mount
	}, [])
	const { useDraft } = useContext(PluxumUiContext)
	// oxlint-disable-next-line react/hooks -- The host supplies a fixed hook for the provider's lifetime.
	useDraft({
		key: draftKey,
		value,
		pristine: () => latest.current === (defaultValue ?? ''),
		restore: setValue,
		formOf: () => box.current,
	})
	const isPassword = type === 'password'
	const resolvedType = isPassword && showPassword ? 'text' : type
	return (
		<TextField
			ref={box}
			name={name}
			isRequired={required}
			maxLength={maxLength}
			minLength={minLength}
			type={resolvedType}
			autoComplete={autoComplete}
			// Controlled only for a draft; otherwise the field keeps the browser's own state.
			{...(draftKey === undefined
				? {
						defaultValue,
						...(onValueChange !== undefined ? { onChange: (next: string) => setValue(next) } : {}),
					}
				: { value, onChange: setValue })}
			className={className}
			fullWidth
		>
			<Label>{label}</Label>
			{isPassword ? (
				<div className="relative flex w-full items-center">
					<Input
						placeholder={placeholder}
						autoFocus={autoFocus}
						pattern={pattern}
						className="w-full pr-10"
					/>
					<button
						type="button"
						aria-label={showPassword ? t`隐藏密码` : t`显示密码`}
						aria-pressed={showPassword}
						onClick={() => setShowPassword((visible) => !visible)}
						className="text-ink-weak hover:text-ink-strong focus-visible:outline-[var(--c-accent)] absolute right-1 inline-flex size-7 cursor-pointer items-center justify-center rounded-[2px] outline-none focus-visible:outline-2"
					>
						{showPassword ? <EyeOff aria-hidden size={15} /> : <Eye aria-hidden size={15} />}
					</button>
				</div>
			) : (
				<Input placeholder={placeholder} autoFocus={autoFocus} pattern={pattern} />
			)}
			{hint !== undefined && <Description>{hint}</Description>}
		</TextField>
	)
}

/**
 * A native `<select>` dressed as the forum's fields: same height, border, corner and focus colour
 * as the inputs beside it, with the theme's chevron instead of the browser's own arrow. Native, so
 * phones keep their own picker. `className` sizes the wrapper.
 */
export function NativeSelect({ className, ...props }: ComponentProps<'select'>) {
	return (
		<span className={`relative inline-flex min-w-0 ${className ?? ''}`}>
			<select
				{...props}
				className="border-line bg-page text-ink-strong hover:border-ink-weak focus:border-accent h-control w-full min-w-0 cursor-pointer appearance-none truncate rounded-[2px] border pr-8 pl-2.5 text-ui outline-none"
			/>
			<ChevronDown
				aria-hidden
				size={14}
				className="text-ink-weak pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2"
			/>
		</span>
	)
}
