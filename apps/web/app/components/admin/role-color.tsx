import { ColorArea, ColorField, ColorPicker, ColorSlider, ColorSwatch } from '@heroui/react'
import { Trans, useLingui } from '@lingui/react/macro'
import { Pipette } from 'lucide-react'
import { useState } from 'react'
import { parseColor, type Color } from 'react-aria-components/ColorPicker'

import { Button } from '@pluxum/ui'

/** A strong row and a light row of the same hues, for dark and light themes. */
const SWATCHES = [
	'#e03131',
	'#c2255c',
	'#9c36b5',
	'#6741d9',
	'#3b5bdb',
	'#1971c2',
	'#0c8599',
	'#099268',
	'#2f9e44',
	'#66a80f',
	'#f08c00',
	'#e8590c',
	'#868e96',
	'#ff8787',
	'#f783ac',
	'#da77f2',
	'#9775fa',
	'#748ffc',
	'#4dabf7',
	'#3bc9db',
	'#38d9a9',
	'#69db7c',
	'#a9e34b',
	'#ffd43b',
	'#ffa94d',
	'#ced4da',
] as const

const SWATCH =
	'size-6 shrink-0 cursor-pointer rounded-[2px] outline-offset-2 focus-visible:outline-2 focus-visible:outline-[var(--c-accent)]'

const hsb = (hex: string) => parseColor(hex).toFormat('hsb')
const hexOf = (color: Color) => color.toString('hex').toLowerCase()

/** A role's colour: none, one of the swatches, or any colour from the picker (`#rrggbb`). */
export function RoleColor({
	value,
	onChange,
}: {
	value: string | null
	onChange: (color: string | null) => void
}) {
	const { t } = useLingui()
	// Kept as HSB while dragging, since a round trip through hex loses the hue of greys and black.
	const [picked, setPicked] = useState(() => hsb(value ?? '#1971c2'))
	if (value !== null && hexOf(picked) !== value) setPicked(hsb(value))
	const custom = value !== null && !SWATCHES.some((swatch) => swatch === value)

	return (
		<div className="flex flex-col items-start gap-2">
			{/* 13 swatches to a row. */}
			<div className="flex max-w-96 flex-wrap gap-1.5">
				{SWATCHES.map((swatch) => (
					<button
						key={swatch}
						type="button"
						aria-label={swatch}
						aria-pressed={value === swatch}
						onClick={() => onChange(swatch)}
						className={`${SWATCH} ${value === swatch ? 'ring-ink-strong ring-2' : ''}`}
						style={{ backgroundColor: swatch }}
					/>
				))}
			</div>
			<div className="flex flex-wrap items-center gap-1.5">
				<Button
					size="sm"
					type="button"
					tone={value === null ? 'secondary' : 'ghost'}
					aria-pressed={value === null}
					onPress={() => onChange(null)}
				>
					<Trans>默认</Trans>
				</Button>
				<ColorPicker
					value={picked}
					onChange={(next) => {
						setPicked(next)
						onChange(hexOf(next))
					}}
				>
					<ColorPicker.Trigger
						className={`text-ink-weak hover:text-ink-strong flex cursor-pointer items-center gap-1.5 rounded-[2px] px-2 py-1 text-meta ${
							custom ? 'bg-selected text-ink-strong' : ''
						}`}
					>
						{custom ? (
							<span className="size-3.5 rounded-[2px]" style={{ backgroundColor: value }} />
						) : (
							<Pipette aria-hidden size={14} />
						)}
						<Trans>自定义颜色</Trans>
					</ColorPicker.Trigger>
					<ColorPicker.Popover className="flex w-60 flex-col gap-3 p-3">
						<ColorArea
							aria-label={t`饱和度和亮度`}
							className="w-full max-w-full"
							colorSpace="hsb"
							xChannel="saturation"
							yChannel="brightness"
						>
							<ColorArea.Thumb />
						</ColorArea>
						<ColorSlider aria-label={t`色相`} channel="hue" colorSpace="hsb" className="px-1">
							<ColorSlider.Track>
								<ColorSlider.Thumb />
							</ColorSlider.Track>
						</ColorSlider>
						<ColorField aria-label={t`颜色代码`}>
							<ColorField.Group variant="secondary">
								<ColorField.Prefix>
									<ColorSwatch size="xs" />
								</ColorField.Prefix>
								<ColorField.Input className="font-mono" />
							</ColorField.Group>
						</ColorField>
					</ColorPicker.Popover>
				</ColorPicker>
			</div>
		</div>
	)
}
