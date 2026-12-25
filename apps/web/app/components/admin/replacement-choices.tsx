import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import type { MetaDto } from '@pluxum/domain'
import type { ReplaceableComponent } from '@pluxum/sdk/web'
import { NativeSelect, Notice, Panel, SectionLabel } from '@pluxum/ui'
import { useState } from 'react'

import { replacementOffers } from '../../lib/replaceable'

const COMPONENT_LABELS: Readonly<Record<ReplaceableComponent, MessageDescriptor>> = {
	PostBody: msg`正文`,
	Avatar: msg`头像`,
	UserBadge: msg`角色徽章`,
	PostHeader: msg`楼层头部`,
	ThreadListItem: msg`主题列表项`,
	'Composer.Toolbar': msg`编辑器工具栏`,
}

type Choices = MetaDto['replacements']

// An extension ID is never empty or starts with a colon, so these cannot be mistaken for one.
const AUTOMATIC = ''
const BUILT_IN = ':built-in'

/**
 * Which extension draws each host component that running extensions offer to replace. Draws
 * nothing while there is no offer. `onSave` answers with an error message, or null once saved.
 */
export function ReplacementChoices({
	running,
	choices,
	onSave,
}: {
	running: readonly string[]
	choices: Choices
	onSave: (choices: Choices) => Promise<string | null>
}) {
	const { t, i18n } = useLingui()
	const [saving, setSaving] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const offers = replacementOffers(running)
	if (offers.length === 0) return null

	const choose = async (name: ReplaceableComponent, value: string) => {
		const { [name]: _replaced, ...rest } = choices
		setSaving(true)
		setError(null)
		setError(
			await onSave(
				value === AUTOMATIC ? rest : { ...rest, [name]: value === BUILT_IN ? null : value },
			),
		)
		setSaving(false)
	}

	return (
		<Panel className="border-line-soft flex flex-col gap-3 border px-5 py-4">
			<SectionLabel>
				<Trans>界面组件</Trans>
			</SectionLabel>
			<p className="text-ink-weak text-meta">
				<Trans>有模块可以替换以下组件，选择由谁显示。</Trans>
			</p>
			<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
				{offers.map(({ name, extIds }) => {
					const choice = choices[name]
					const first = extIds[0]
					return (
						<label key={name} className="flex min-w-0 flex-col gap-1">
							<span className="text-ink-weak text-meta">{i18n._(COMPONENT_LABELS[name])}</span>
							<NativeSelect
								name={name}
								value={choice === undefined ? AUTOMATIC : (choice ?? BUILT_IN)}
								disabled={saving}
								onChange={(event) => void choose(name, event.currentTarget.value)}
							>
								<option value={AUTOMATIC}>{t`自动（${first}）`}</option>
								<option value={BUILT_IN}>{t`内置`}</option>
								{extIds.map((extId) => (
									<option key={extId} value={extId}>
										{extId}
									</option>
								))}
								{typeof choice === 'string' && !extIds.includes(choice) && (
									<option value={choice}>{t`${choice}（未运行）`}</option>
								)}
							</NativeSelect>
						</label>
					)
				})}
			</div>
			{error !== null && <Notice tone="danger">{error}</Notice>}
		</Panel>
	)
}
