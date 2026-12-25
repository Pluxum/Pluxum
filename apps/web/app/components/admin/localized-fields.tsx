import {
	pickLocalizedFields,
	SECONDARY_LOCALES,
	type CategoryI18n,
	type RoleI18n,
} from '@pluxum/domain'
import { Trans, useLingui } from '@lingui/react/macro'

type LocalizedFieldKey = 'name' | 'description'

/**
 * Collapsible secondary-locale fields editor shared by CategoryForm and RoleForm.
 * Keeps single-language admin forms compact while letting multilingual sites fill overrides.
 */
export function LocalizedFieldsEditor({
	value,
	onChange,
	fields,
	nameMax,
	descriptionMax,
	disabled,
}: Readonly<{
	value: CategoryI18n | RoleI18n
	onChange: (next: CategoryI18n | RoleI18n) => void
	fields: readonly LocalizedFieldKey[]
	nameMax?: number
	descriptionMax?: number
	disabled?: boolean
}>) {
	const { t } = useLingui()
	const filled = SECONDARY_LOCALES.filter((locale) => {
		const entry = value[locale.id]
		return entry !== undefined && fields.some((field) => (entry[field] ?? '').trim() !== '')
	}).map((locale) => locale.short)

	const updateField = (localeId: string, field: LocalizedFieldKey, text: string) => {
		const prev = value[localeId] ?? {}
		const nextEntry: { name?: string; description?: string } = { ...prev }
		if (text === '') {
			delete nextEntry[field]
		} else {
			nextEntry[field] = text
		}
		const next: Record<string, { name?: string; description?: string }> = { ...value }
		if (Object.keys(nextEntry).length === 0) {
			delete next[localeId]
		} else {
			next[localeId] = nextEntry
		}
		onChange(next)
	}

	return (
		<details className="border-line-soft rounded-[2px] border px-3 py-2">
			<summary className="text-ink-weak hover:text-ink-strong cursor-pointer text-meta flex items-center gap-2 select-none">
				<span>
					<Trans>多语言翻译</Trans>
				</span>
				{filled.length > 0 && (
					<span className="text-ink-faint text-micro font-mono">{filled.join(', ')}</span>
				)}
			</summary>
			<div className="mt-2.5 flex flex-col gap-3">
				{SECONDARY_LOCALES.map((locale) => {
					const entry = value[locale.id] ?? {}
					return (
						<div key={locale.id} className="flex flex-col gap-2">
							<span className="text-ink-faint text-micro font-bold" lang={locale.id}>
								{locale.label} ({locale.id})
							</span>
							<div className="flex flex-wrap gap-2">
								{fields.includes('name') && (
									<label className="flex min-w-0 flex-1 basis-40 flex-col gap-1">
										<span className="text-ink-weak text-micro">
											<Trans>名称</Trans>
										</span>
										<input
											disabled={disabled}
											maxLength={nameMax}
											value={entry.name ?? ''}
											onChange={(event) =>
												updateField(locale.id, 'name', event.currentTarget.value)
											}
											placeholder={t`留空使用默认`}
											className="input w-full"
										/>
									</label>
								)}
								{fields.includes('description') && (
									<label className="flex min-w-0 flex-1 basis-56 flex-col gap-1">
										<span className="text-ink-weak text-micro">
											<Trans>简介</Trans>
										</span>
										<input
											disabled={disabled}
											maxLength={descriptionMax}
											value={entry.description ?? ''}
											onChange={(event) =>
												updateField(locale.id, 'description', event.currentTarget.value)
											}
											placeholder={t`留空使用默认`}
											className="input w-full"
										/>
									</label>
								)}
							</div>
						</div>
					)
				})}
			</div>
		</details>
	)
}

export function localizedCategoryName(
	category: Readonly<{ name: string; description?: string; i18n?: CategoryI18n }>,
	locale: string,
): string {
	return pickLocalizedFields(
		{ name: category.name, description: category.description ?? '' },
		category.i18n,
		locale,
	).name
}

export function normalizeI18nPayload(
	value: CategoryI18n | RoleI18n,
): Record<string, { name?: string; description?: string }> {
	const out: Record<string, { name?: string; description?: string }> = {}
	for (const [locale, entry] of Object.entries(value)) {
		const cleaned: { name?: string; description?: string } = {}
		if (entry.name?.trim()) cleaned.name = entry.name.trim()
		if (entry.description?.trim()) cleaned.description = entry.description.trim()
		if (Object.keys(cleaned).length > 0) out[locale] = cleaned
	}
	return out
}

export function equalI18n(a: CategoryI18n | RoleI18n, b: CategoryI18n | RoleI18n): boolean {
	return JSON.stringify(normalizeI18nPayload(a)) === JSON.stringify(normalizeI18nPayload(b))
}
