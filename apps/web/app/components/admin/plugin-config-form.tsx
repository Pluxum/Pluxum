import { Trans, useLingui } from '@lingui/react/macro'
import { Eye, EyeOff, Plus, Trash2 } from 'lucide-react'
import { createContext, use, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'

import { Button, FormError, NativeSelect, Notice, Tag } from '@pluxum/ui'
import {
	cloneConfigValue,
	extractPluginConfigDefaults,
	isPlainObject,
	isSecretField,
	schemaPrimaryType,
	validateConfigValue,
	type JsonSchemaProperty,
	type PluginConfigSchema,
} from '../../lib/admin-p4'
import { localizeConfigSchema } from '../../lib/config-schema-i18n'
import { BoardField, type BoardChoice } from './board-field'
import { Toggle } from './toggle'

/** What a `boards` field picks from; without it the field is typed. */
const Boards = createContext<readonly BoardChoice[] | undefined>(undefined)

/** By switch, the switches that must be on for it (`x-ui.requires`), all as field paths. */
function requirementsOf(
	schema: JsonSchemaProperty,
	path = '',
): Readonly<Record<string, readonly string[]>> {
	const own = schema['x-ui']?.requires
	return Object.assign(
		own === undefined ? {} : { [path]: own },
		...Object.entries(schema.properties ?? {}).map(([name, child]) =>
			requirementsOf(child, path === '' ? name : `${path}.${name}`),
		),
	)
}

/** Fields sit side by side where there is room; sections and long inputs take the whole row. */
const FIELD_GRID =
	'grid grid-cols-[repeat(auto-fill,minmax(min(17rem,100%),1fr))] items-start gap-x-6 gap-y-4'

export type PluginConfigSubmitResult =
	| Readonly<{ ok: true }>
	| Readonly<{ ok: false; error: string; field?: string; secret?: string; sudoRequired?: boolean }>

const DRAFT_STORAGE_PREFIX = 'pluxum:admin-config-draft:'

export function savePluginConfigDraft(pluginId: string, draft: Record<string, unknown>): void {
	try {
		window.sessionStorage.setItem(`${DRAFT_STORAGE_PREFIX}${pluginId}`, JSON.stringify(draft))
	} catch {
		// sessionStorage may be blocked in private windows.
	}
}

function takePluginConfigDraft(pluginId: string): Record<string, unknown> | null {
	try {
		const raw = window.sessionStorage.getItem(`${DRAFT_STORAGE_PREFIX}${pluginId}`)
		if (!raw) return null
		window.sessionStorage.removeItem(`${DRAFT_STORAGE_PREFIX}${pluginId}`)
		const parsed: unknown = JSON.parse(raw)
		return isPlainObject(parsed) ? parsed : null
	} catch {
		return null
	}
}

export interface PluginConfigSubmitMeta {
	/** Flat map of non-empty newly typed secrets keyed by dot-path (top-level fields use their leaf key). */
	readonly secrets: Record<string, string>
	/** Dot-paths of secrets present in `secrets`. */
	readonly changedSecretKeys: readonly string[]
	readonly revision?: number | null
	/** Re-runs the submission using the latest form state (e.g. automatically after sudo unlocks). */
	readonly retry?: () => Promise<void>
}

export interface PluginConfigFormProps {
	pluginId: string
	schema: PluginConfigSchema
	initialValue?: Record<string, unknown> | null
	/** Keys (top-level or dot-paths) whose write-only secrets are already stored on the server. */
	configuredSecrets?: readonly string[]
	revision?: number | null
	disabled?: boolean
	onSubmit: (
		value: Record<string, unknown>,
		meta: PluginConfigSubmitMeta,
	) => Promise<PluginConfigSubmitResult | void> | PluginConfigSubmitResult | void
	/** Whether leaving now would lose edits: not while they are being saved, nor once the form is gone. */
	onDirtyChange?: (dirty: boolean) => void
	/** Receives a callback returning the current non-secret draft (used before an OIDC sudo redirect). */
	draftGetterRef?: React.RefObject<(() => Record<string, unknown>) | null>
	/** The boards a `boards` field picks from. */
	boards?: readonly BoardChoice[]
}

function stripSecretsFromObject(
	schema: JsonSchemaProperty,
	value: Record<string, unknown>,
): Record<string, unknown> {
	const properties = schema.properties
	if (!properties) return cloneConfigValue(value)
	const out: Record<string, unknown> = {}
	for (const [key, entry] of Object.entries(value)) {
		const prop = properties[key]
		if (prop && isSecretField(prop)) continue
		if (prop && schemaPrimaryType(prop) === 'object' && isPlainObject(entry)) {
			out[key] = stripSecretsFromObject(prop, entry)
		} else {
			out[key] = cloneConfigValue(entry)
		}
	}
	return out
}

function mergeConfigValues(
	defaults: Record<string, unknown>,
	initial: Record<string, unknown>,
	schema: JsonSchemaProperty,
): Record<string, unknown> {
	const out: Record<string, unknown> = cloneConfigValue(defaults)
	for (const [key, entry] of Object.entries(initial)) {
		const prop = schema.properties?.[key]
		if (prop && isSecretField(prop)) continue
		if (prop && schemaPrimaryType(prop) === 'object' && isPlainObject(entry)) {
			const existing = isPlainObject(out[key]) ? out[key] : {}
			out[key] = mergeConfigValues(existing, entry, prop)
		} else {
			out[key] = cloneConfigValue(entry)
		}
	}
	return out
}

function orderedEntries(schema: JsonSchemaProperty): Array<[string, JsonSchemaProperty]> {
	const entries = Object.entries(schema.properties ?? {}).filter(
		([, prop]) => prop['x-ui']?.hidden !== true,
	)
	const order = schema['x-ui']?.order
	if (!order || order.length === 0) return entries
	const rank = new Map(order.map((name, index) => [name, index]))
	return entries.toSorted(([a], [b]) => {
		const ra = rank.get(a) ?? Number.MAX_SAFE_INTEGER
		const rb = rank.get(b) ?? Number.MAX_SAFE_INTEGER
		return ra - rb
	})
}

function buildBaseline(
	schema: PluginConfigSchema,
	initialValue: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
	const defaults = extractPluginConfigDefaults(schema)
	if (!initialValue) return defaults
	return mergeConfigValues(defaults, stripSecretsFromObject(schema, initialValue), schema)
}

function collectDirtyPaths(
	schema: JsonSchemaProperty,
	baseline: Record<string, unknown>,
	draft: Record<string, unknown>,
	secretDraft: ReadonlyMap<string, string>,
	prefix: string,
	out: Set<string>,
): void {
	const props = schema.properties ?? {}
	for (const [key, prop] of Object.entries(props)) {
		const path = prefix === '' ? key : `${prefix}.${key}`
		if (isSecretField(prop)) {
			const typed = secretDraft.get(path)
			if (typed !== undefined && typed.trim() !== '') out.add(path)
			continue
		}
		const prev = baseline[key]
		const next = draft[key]
		if (schemaPrimaryType(prop) === 'object' && prop.properties !== undefined) {
			const prevObj = isPlainObject(prev) ? prev : {}
			const nextObj = isPlainObject(next) ? next : {}
			collectDirtyPaths(prop, prevObj, nextObj, secretDraft, path, out)
			continue
		}
		if (JSON.stringify(prev) !== JSON.stringify(next)) {
			out.add(path)
		}
	}
}

function setNestedValue(
	root: Record<string, unknown>,
	segments: readonly string[],
	value: unknown,
): Record<string, unknown> {
	const [head, ...rest] = segments
	if (head === undefined) return root
	if (rest.length === 0) {
		const copy = { ...root }
		if (value === undefined) delete copy[head]
		else copy[head] = value
		return copy
	}
	const existing = isPlainObject(root[head]) ? root[head] : {}
	return {
		...root,
		[head]: setNestedValue(existing, rest, value),
	}
}

export interface BuiltConfigAndSecrets {
	/** Non-secret config payload for `PUT .../config` `body.value`. Never contains newly typed secret strings. */
	readonly value: Record<string, unknown>
	/** Flat map of non-empty newly typed secrets keyed by dot-path (top-level fields use their leaf key). */
	readonly secrets: Record<string, string>
	/** Dot-paths of secrets present in `secrets`. */
	readonly changedSecretKeys: readonly string[]
	/** Merged object containing both non-secret values and newly typed secrets strictly for schema validation. */
	readonly validationTarget: Record<string, unknown>
}

function collectConfigAndSecrets(
	schema: JsonSchemaProperty,
	draft: Record<string, unknown>,
	secretDraft: ReadonlyMap<string, string>,
	prefix: string,
	secrets: Record<string, string>,
	changedSecretKeys: string[],
): { readonly value: Record<string, unknown>; readonly validationTarget: Record<string, unknown> } {
	const valueOut: Record<string, unknown> = {}
	const validationOut: Record<string, unknown> = {}
	const props = schema.properties ?? {}
	for (const [key, prop] of Object.entries(props)) {
		const path = prefix === '' ? key : `${prefix}.${key}`
		if (isSecretField(prop)) {
			const typed = secretDraft.get(path)
			if (typed !== undefined && typed !== '') {
				secrets[path] = typed
				changedSecretKeys.push(path)
				validationOut[key] = typed
			}
			continue
		}
		const rawValue = draft[key]
		if (schemaPrimaryType(prop) === 'object' && prop.properties !== undefined) {
			const nestedObj = isPlainObject(rawValue) ? rawValue : {}
			const nested = collectConfigAndSecrets(
				prop,
				nestedObj,
				secretDraft,
				path,
				secrets,
				changedSecretKeys,
			)
			if (Object.keys(nested.value).length > 0 || rawValue !== undefined) {
				valueOut[key] = nested.value
			}
			if (Object.keys(nested.validationTarget).length > 0 || rawValue !== undefined) {
				validationOut[key] = nested.validationTarget
			}
			continue
		}
		if (rawValue !== undefined) {
			valueOut[key] = cloneConfigValue(rawValue)
			validationOut[key] = cloneConfigValue(rawValue)
		}
	}
	return { value: valueOut, validationTarget: validationOut }
}

/**
 * Separates non-secret configuration `value` from newly typed `secrets`.
 * `secrets` is flat and keyed by dot-path (top-level fields use their leaf key).
 * `validationTarget` merges both strictly for client-side JSON Schema validation.
 */
export function buildConfigAndSecrets(
	schema: JsonSchemaProperty,
	draft: Record<string, unknown>,
	secretDraft: ReadonlyMap<string, string>,
): BuiltConfigAndSecrets {
	const secrets: Record<string, string> = {}
	const changedSecretKeys: string[] = []
	const { value, validationTarget } = collectConfigAndSecrets(
		schema,
		draft,
		secretDraft,
		'',
		secrets,
		changedSecretKeys,
	)
	return { value, secrets, changedSecretKeys, validationTarget }
}

function defaultForSchema(prop: JsonSchemaProperty): unknown {
	if (prop.default !== undefined) return cloneConfigValue(prop.default)
	const type = schemaPrimaryType(prop)
	if (type === 'boolean') return false
	if (type === 'number' || type === 'integer') return 0
	if (type === 'object' && prop.properties !== undefined) {
		return extractPluginConfigDefaults(prop)
	}
	if (type === 'object') return {}
	if (type === 'array') return []
	return ''
}

function formatEnumOption(value: string | number | boolean): string {
	return String(value)
}

const EMPTY_SECRETS: readonly string[] = []

export function PluginConfigForm({
	pluginId,
	schema,
	initialValue,
	configuredSecrets = EMPTY_SECRETS,
	revision,
	disabled = false,
	onSubmit,
	onDirtyChange,
	draftGetterRef,
	boards,
}: PluginConfigFormProps) {
	const { t, i18n } = useLingui()
	const formId = useId()
	const localizedSchema = useMemo(() => localizeConfigSchema(schema, i18n), [schema, i18n])
	const baseline = useMemo(() => buildBaseline(schema, initialValue), [schema, initialValue])
	const baselineKey = useMemo(() => JSON.stringify(baseline), [baseline])
	const configuredSecretSet = useMemo(() => new Set(configuredSecrets), [configuredSecrets])

	const [draft, setDraft] = useState<Record<string, unknown>>(() => cloneConfigValue(baseline))
	const [secretDraft, setSecretDraft] = useState<Map<string, string>>(() => new Map())
	const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
	const [jsonErrors, setJsonErrors] = useState<Record<string, string>>({})
	const [submitError, setSubmitError] = useState<string | undefined>(undefined)
	const [savedNotice, setSavedNotice] = useState(false)
	const [pending, setPending] = useState(false)
	const [seenBaselineKey, setSeenBaselineKey] = useState(baselineKey)
	const [resetToken, setResetToken] = useState(0)

	// Restore a non-secret draft stashed before an OIDC sudo redirect.
	useEffect(() => {
		const stashed = takePluginConfigDraft(pluginId)
		if (stashed) {
			// oxlint-disable-next-line react/set-state-in-effect -- the server cannot read session storage, so this waits for hydration; it runs once.
			setDraft(stashed)
			setResetToken((prev) => prev + 1)
		}
	}, [pluginId])

	const draftRef = useRef(draft)
	useEffect(() => {
		draftRef.current = draft
	}, [draft])
	useEffect(() => {
		if (!draftGetterRef) return undefined
		draftGetterRef.current = () => draftRef.current
		return () => {
			draftGetterRef.current = null
		}
	}, [draftGetterRef])

	if (seenBaselineKey !== baselineKey) {
		setSeenBaselineKey(baselineKey)
		setDraft(cloneConfigValue(baseline))
		setSecretDraft(new Map())
		setFieldErrors({})
		setJsonErrors({})
		setSubmitError(undefined)
		setSavedNotice(false)
		setResetToken(resetToken + 1)
	}

	const changedPaths = useMemo(() => {
		const out = new Set<string>()
		collectDirtyPaths(schema, baseline, draft, secretDraft, '', out)
		return out
	}, [schema, baseline, draft, secretDraft])

	const dirty = changedPaths.size > 0
	const onDirtyRef = useRef(onDirtyChange)
	useEffect(() => {
		onDirtyRef.current = onDirtyChange
	}, [onDirtyChange])
	const unsaved = dirty && !pending
	useEffect(() => {
		onDirtyRef.current?.(unsaved)
		return () => onDirtyRef.current?.(false)
	}, [unsaved])

	const updateField = (path: string, value: unknown) => {
		setSavedNotice(false)
		setSubmitError(undefined)
		setDraft((prev) => {
			let next = setNestedValue(prev, path.split('.'), value)
			// Turning one on turns on what it requires; turning one off turns off what requires it.
			const requires = requirementsOf(schema)
			const linked =
				value === true
					? (requires[path] ?? [])
					: value === false
						? Object.keys(requires).filter((other) => requires[other]?.includes(path))
						: []
			for (const other of linked) next = setNestedValue(next, other.split('.'), value)
			return next
		})
		setFieldErrors((prev) => {
			if (!(path in prev)) return prev
			const next = { ...prev }
			delete next[path]
			return next
		})
	}

	const updateSecret = (path: string, value: string) => {
		setSavedNotice(false)
		setSubmitError(undefined)
		setSecretDraft((prev) => {
			const next = new Map(prev)
			if (value === '') next.delete(path)
			else next.set(path, value)
			return next
		})
		setFieldErrors((prev) => {
			if (!(path in prev)) return prev
			const next = { ...prev }
			delete next[path]
			return next
		})
	}

	const updateJsonError = useCallback((path: string, message: string | undefined) => {
		setJsonErrors((prev) => {
			if (message === undefined) {
				if (!(path in prev)) return prev
				const next = { ...prev }
				delete next[path]
				return next
			}
			if (prev[path] === message) return prev
			return { ...prev, [path]: message }
		})
	}, [])

	const handleReset = () => {
		setDraft(cloneConfigValue(baseline))
		setSecretDraft(new Map())
		setFieldErrors({})
		setJsonErrors({})
		setSubmitError(undefined)
		setSavedNotice(false)
		setResetToken((prev) => prev + 1)
	}

	const submitCurrentRef = useRef<() => Promise<void>>(async () => undefined)
	const submitCurrent = async () => {
		if (disabled || pending) return
		if (Object.keys(jsonErrors).length > 0) {
			setFieldErrors((prev) => ({ ...prev, ...jsonErrors }))
			setSubmitError(t`请先修正格式不正确的 JSON 配置项`)
			setSavedNotice(false)
			return
		}
		const built = buildConfigAndSecrets(schema, draft, secretDraft)
		const validationErrors = validateConfigValue(schema, built.validationTarget, {
			configuredSecrets: configuredSecretSet,
			i18n,
		})
		if (Object.keys(validationErrors).length > 0) {
			setFieldErrors(validationErrors)
			setSubmitError(t`请先修正标红的配置项`)
			setSavedNotice(false)
			return
		}
		setFieldErrors({})
		setSubmitError(undefined)
		setSavedNotice(false)
		setPending(true)
		try {
			const result = await onSubmit(built.value, {
				secrets: built.secrets,
				changedSecretKeys: built.changedSecretKeys,
				revision,
				retry: () => submitCurrentRef.current(),
			})
			if (result && !result.ok) {
				setSubmitError(result.error)
				if (result.secret) {
					setFieldErrors({ [result.secret]: result.error })
				} else if (result.field) {
					setFieldErrors({ [result.field]: result.error })
				}
				return
			}
			setSecretDraft(new Map())
			setSavedNotice(true)
		} catch (error) {
			setSubmitError(error instanceof Error ? error.message : t`保存失败，请稍后再试`)
		} finally {
			setPending(false)
		}
	}
	useEffect(() => {
		submitCurrentRef.current = submitCurrent
	})

	const handleSubmit = async (event: React.FormEvent) => {
		event.preventDefault()
		await submitCurrent()
	}

	const entries = orderedEntries(localizedSchema)
	const requiredKeys = new Set(localizedSchema.required ?? [])
	const changedCount = changedPaths.size

	return (
		<form
			id={`${formId}-${pluginId}`}
			onSubmit={(event) => void handleSubmit(event)}
			noValidate
			className="flex flex-col gap-4"
			data-plugin-config-form={pluginId}
		>
			{localizedSchema.title && (
				<div>
					<h3 className="text-ink-strong text-title font-bold">{localizedSchema.title}</h3>
					{localizedSchema.description && (
						<p className="text-ink-weak text-meta">{localizedSchema.description}</p>
					)}
				</div>
			)}
			{entries.length === 0 ? (
				<Notice tone="info">
					<Trans>无可编辑配置</Trans>
				</Notice>
			) : (
				<Boards value={boards}>
					<div className={FIELD_GRID}>
						{entries.map(([key, prop]) => (
							<SchemaField
								key={key}
								fieldId={`${formId}-${key}`}
								name={key}
								path={key}
								schema={prop}
								value={draft[key]}
								secretValue={secretDraft.get(key) ?? ''}
								required={requiredKeys.has(key)}
								disabled={disabled || pending}
								errors={fieldErrors}
								configuredSecrets={configuredSecretSet}
								onChange={updateField}
								onSecretChange={updateSecret}
								onJsonErrorChange={updateJsonError}
								secretDraft={secretDraft}
								resetToken={resetToken}
							/>
						))}
					</div>
				</Boards>
			)}
			<FormError message={submitError} />
			{savedNotice && (
				<Notice tone="success">
					<Trans>配置已保存</Trans>
				</Notice>
			)}
			<div className="border-line-soft flex flex-wrap items-center justify-end gap-2 border-t pt-3">
				<span className="text-ink-faint mr-auto text-meta tabular-nums">
					{dirty && t`${changedCount} 项未保存`}
				</span>
				<Button
					type="button"
					size="sm"
					tone="ghost"
					isDisabled={!dirty || pending || disabled}
					onPress={handleReset}
				>
					<Trans>重置</Trans>
				</Button>
				<Button
					type="submit"
					size="sm"
					tone="primary"
					isPending={pending}
					isDisabled={disabled || entries.length === 0}
				>
					<Trans>保存配置</Trans>
				</Button>
			</div>
		</form>
	)
}

interface SchemaFieldProps {
	fieldId: string
	name: string
	path: string
	schema: JsonSchemaProperty
	value: unknown
	secretValue: string
	secretDraft: ReadonlyMap<string, string>
	required: boolean
	disabled: boolean
	errors: Readonly<Record<string, string>>
	configuredSecrets: ReadonlySet<string>
	onChange: (path: string, value: unknown) => void
	onSecretChange: (path: string, value: string) => void
	onJsonErrorChange: (path: string, message: string | undefined) => void
	resetToken: number
}

function SchemaField({
	fieldId,
	name,
	path,
	schema,
	value,
	secretValue,
	secretDraft,
	required,
	disabled,
	errors,
	configuredSecrets,
	onChange,
	onSecretChange,
	onJsonErrorChange,
	resetToken,
}: SchemaFieldProps) {
	const { t } = useLingui()
	const label = schema.title ?? name
	const error = errors[path]
	const primaryType = schemaPrimaryType(schema)
	const secret = isSecretField(schema)
	const isConfigured = configuredSecrets.has(path) || configuredSecrets.has(name)
	const boards = use(Boards)

	if (schema['x-ui']?.widget === 'boards' && boards !== undefined) {
		return (
			<div className="col-span-full">
				<BoardField
					boards={boards}
					format={primaryType === 'array' ? 'list' : 'comma'}
					label={label}
					value={value}
					disabled={disabled}
					onChange={(next) => onChange(path, next)}
				/>
				{error && <p className="field-error text-danger">{error}</p>}
			</div>
		)
	}

	if (secret) {
		return (
			<SecretField
				fieldId={fieldId}
				label={label}
				description={schema.description}
				placeholder={schema['x-ui']?.placeholder}
				required={required}
				configured={isConfigured}
				value={secretValue}
				disabled={disabled}
				error={error}
				onChange={(next) => onSecretChange(path, next)}
			/>
		)
	}

	if (primaryType === 'object' && schema.properties !== undefined) {
		if (schema['x-ui']?.widget === 'locale-group') {
			const objValue = isPlainObject(value) ? value : {}
			const nestedRequired = new Set(schema.required ?? [])
			const filledLocales = orderedEntries(schema).filter(([childKey]) => {
				const entry = objValue[childKey]
				if (typeof entry === 'string') return entry.trim() !== ''
				if (Array.isArray(entry))
					return entry.some((item) => typeof item === 'string' && item.trim() !== '')
				if (isPlainObject(entry)) {
					return Object.values(entry).some((item) => typeof item === 'string' && item.trim() !== '')
				}
				return false
			})
			return (
				<details className="border-line-soft col-span-full rounded-[2px] border px-3 py-2">
					<summary className="text-ink-weak hover:text-ink-strong cursor-pointer text-meta flex items-center gap-2 select-none">
						<span className="font-medium">{label}</span>
						{filledLocales.length > 0 && (
							<span className="text-ink-faint text-micro font-mono">
								{filledLocales.map(([childKey]) => childKey).join(', ')}
							</span>
						)}
					</summary>
					<div className={`mt-3 ${FIELD_GRID}`}>
						{schema.description && (
							<p className="text-ink-faint col-span-full text-micro">{schema.description}</p>
						)}
						{orderedEntries(schema).map(([childKey, childSchema]) => {
							const childPath = `${path}.${childKey}`
							return (
								<SchemaField
									key={childPath}
									fieldId={`${fieldId}-${childKey}`}
									name={childKey}
									path={childPath}
									schema={childSchema}
									value={objValue[childKey]}
									secretValue={secretDraft.get(childPath) ?? ''}
									secretDraft={secretDraft}
									required={nestedRequired.has(childKey)}
									disabled={disabled}
									errors={errors}
									configuredSecrets={configuredSecrets}
									onChange={onChange}
									onSecretChange={onSecretChange}
									onJsonErrorChange={onJsonErrorChange}
									resetToken={resetToken}
								/>
							)
						})}
						{error && <p className="field-error text-danger">{error}</p>}
					</div>
				</details>
			)
		}
		const isOptional = !required && schema.default === undefined
		const enabled = !isOptional || isPlainObject(value)
		const objValue = isPlainObject(value) ? value : {}
		const nestedRequired = new Set(schema.required ?? [])
		return (
			<fieldset className="border-line bg-page/40 col-span-full flex min-w-0 flex-col gap-3 rounded-[2px] border p-3">
				<legend className="text-ink-strong flex items-center gap-2 px-1 text-ui font-bold">
					{isOptional && (
						<input
							type="checkbox"
							checked={enabled}
							disabled={disabled}
							aria-label={t`启用 ${label}`}
							onChange={(event) => {
								if (event.currentTarget.checked) {
									onChange(path, extractPluginConfigDefaults(schema))
								} else {
									onChange(path, undefined)
								}
							}}
							className="size-3.5 accent-[var(--c-accent)]"
						/>
					)}
					<span>
						{label}
						{required && <span className="text-danger ml-1">*</span>}
					</span>
				</legend>
				{schema.description && (
					<p className="text-ink-weak -mt-1 text-meta">{schema.description}</p>
				)}
				{enabled ? (
					<div className={FIELD_GRID}>
						{orderedEntries(schema).map(([childKey, childSchema]) => {
							const childPath = `${path}.${childKey}`
							return (
								<SchemaField
									key={childPath}
									fieldId={`${fieldId}-${childKey}`}
									name={childKey}
									path={childPath}
									schema={childSchema}
									value={objValue[childKey]}
									secretValue={secretDraft.get(childPath) ?? ''}
									secretDraft={secretDraft}
									required={nestedRequired.has(childKey)}
									disabled={disabled}
									errors={errors}
									configuredSecrets={configuredSecrets}
									onChange={onChange}
									onSecretChange={onSecretChange}
									onJsonErrorChange={onJsonErrorChange}
									resetToken={resetToken}
								/>
							)
						})}
					</div>
				) : (
					<p className="text-ink-faint text-meta">
						<Trans>未启用</Trans>
					</p>
				)}
				{error && <p className="field-error text-danger">{error}</p>}
			</fieldset>
		)
	}

	if (primaryType === 'object' && schema.properties === undefined) {
		return (
			<div className="col-span-full">
				<JsonObjectField
					fieldId={fieldId}
					label={label}
					description={schema.description}
					required={required}
					value={value}
					disabled={disabled}
					error={error}
					path={path}
					resetToken={resetToken}
					onChange={(next) => onChange(path, next)}
					onJsonErrorChange={onJsonErrorChange}
				/>
			</div>
		)
	}

	if (primaryType === 'array') {
		return (
			<div className="col-span-full">
				<ArrayField
					fieldId={fieldId}
					label={label}
					description={schema.description}
					required={required}
					itemsSchema={schema.items}
					uiHints={schema['x-ui']}
					value={Array.isArray(value) ? value : []}
					disabled={disabled}
					error={error}
					errors={errors}
					path={path}
					resetToken={resetToken}
					onChange={(next) => onChange(path, next)}
					onJsonErrorChange={onJsonErrorChange}
				/>
			</div>
		)
	}

	if (schema.enum !== undefined && schema.enum.length > 0) {
		const enumOptions = schema.enum
		const enumLabels = schema['x-ui']?.enumLabels
		const currentIndex = enumOptions.findIndex((option) => Object.is(option, value))
		return (
			<div className="flex flex-col gap-1">
				<label htmlFor={fieldId} className="label">
					{label}
					{required && <span className="text-danger ml-1">*</span>}
				</label>
				<NativeSelect
					id={fieldId}
					name={path}
					disabled={disabled}
					value={currentIndex >= 0 ? String(currentIndex) : ''}
					aria-invalid={error !== undefined}
					onChange={(event) => {
						const rawIndex = event.currentTarget.value
						if (rawIndex === '') {
							onChange(path, undefined)
							return
						}
						onChange(path, enumOptions[Number(rawIndex)])
					}}
				>
					<option value="">{t`请选择`}</option>
					{enumOptions.map((option, index) => {
						const raw = formatEnumOption(option)
						return (
							<option key={raw} value={String(index)}>
								{enumLabels?.[raw] ?? schema.enumNames?.[index] ?? raw}
							</option>
						)
					})}
				</NativeSelect>
				{schema.description && <p className="description text-ink-faint">{schema.description}</p>}
				{error && <p className="field-error text-danger">{error}</p>}
			</div>
		)
	}

	if (primaryType === 'boolean') {
		return (
			<div className="flex flex-col gap-1">
				<div className="flex items-center justify-between gap-3">
					<label htmlFor={fieldId} className="text-ink-strong cursor-pointer text-ui select-none">
						{label}
					</label>
					<Toggle
						id={fieldId}
						label={label}
						on={value === true}
						disabled={disabled}
						onChange={(next) => onChange(path, next)}
					/>
				</div>
				{schema.description && <p className="description text-ink-faint">{schema.description}</p>}
				{error && <p className="field-error text-danger">{error}</p>}
			</div>
		)
	}

	if (primaryType === 'number' || primaryType === 'integer') {
		return (
			<div className="flex flex-col gap-1">
				<label htmlFor={fieldId} className="label">
					{label}
					{required && <span className="text-danger ml-1">*</span>}
				</label>
				<input
					id={fieldId}
					name={path}
					type="number"
					step={schema['x-ui']?.step ?? (primaryType === 'integer' ? 1 : 'any')}
					min={schema.minimum}
					max={schema.maximum}
					placeholder={schema['x-ui']?.placeholder}
					disabled={disabled}
					aria-invalid={error !== undefined}
					value={typeof value === 'number' && Number.isFinite(value) ? String(value) : ''}
					onChange={(event) => {
						const raw = event.currentTarget.value.trim()
						if (raw === '') {
							onChange(path, undefined)
							return
						}
						const parsed = Number(raw)
						onChange(path, Number.isFinite(parsed) ? parsed : undefined)
					}}
					className="input border-line bg-page text-ink-strong hover:border-ink-weak focus:border-accent w-full border outline-none"
				/>
				{schema.description && <p className="description text-ink-faint">{schema.description}</p>}
				{error && <p className="field-error text-danger">{error}</p>}
			</div>
		)
	}

	const widget = schema['x-ui']?.widget
	const stringValue = typeof value === 'string' ? value : ''
	const inputType =
		schema.format === 'email'
			? 'email'
			: schema.format === 'uri' || schema.format === 'url'
				? 'url'
				: 'text'

	return (
		<div className={`flex flex-col gap-1 ${widget === 'textarea' ? 'col-span-full' : ''}`}>
			<label htmlFor={fieldId} className="label">
				{label}
				{required && <span className="text-danger ml-1">*</span>}
			</label>
			{widget === 'textarea' ? (
				<textarea
					id={fieldId}
					name={path}
					rows={3}
					minLength={schema.minLength}
					maxLength={schema.maxLength}
					placeholder={schema['x-ui']?.placeholder}
					disabled={disabled}
					aria-invalid={error !== undefined}
					value={stringValue}
					onChange={(event) => onChange(path, event.currentTarget.value)}
					className="textarea border-line bg-page text-ink-strong hover:border-ink-weak focus:border-accent w-full border outline-none"
				/>
			) : (
				<input
					id={fieldId}
					name={path}
					type={inputType}
					minLength={schema.minLength}
					maxLength={schema.maxLength}
					pattern={schema.pattern}
					placeholder={schema['x-ui']?.placeholder}
					disabled={disabled}
					aria-invalid={error !== undefined}
					value={stringValue}
					onChange={(event) => onChange(path, event.currentTarget.value)}
					className="input border-line bg-page text-ink-strong hover:border-ink-weak focus:border-accent w-full border outline-none"
				/>
			)}
			{schema.description && <p className="description text-ink-faint">{schema.description}</p>}
			{error && <p className="field-error text-danger">{error}</p>}
		</div>
	)
}

function SecretField({
	fieldId,
	label,
	description,
	placeholder,
	required,
	configured,
	value,
	disabled,
	error,
	onChange,
}: {
	fieldId: string
	label: string
	description?: string
	placeholder?: string
	required: boolean
	configured: boolean
	value: string
	disabled: boolean
	error?: string
	onChange: (next: string) => void
}) {
	const { t } = useLingui()
	const [visible, setVisible] = useState(false)
	return (
		<div className="flex flex-col gap-1">
			<div className="flex items-center gap-2">
				<label htmlFor={fieldId} className="label">
					{label}
					{required && !configured && <span className="text-danger ml-1">*</span>}
				</label>
				<Tag tone={configured ? 'success' : 'neutral'}>
					{configured ? <Trans>已设置</Trans> : <Trans>未设置</Trans>}
				</Tag>
			</div>
			<div className="relative flex w-full items-center">
				<input
					id={fieldId}
					type={visible ? 'text' : 'password'}
					autoComplete="new-password"
					disabled={disabled}
					aria-invalid={error !== undefined}
					value={value}
					placeholder={placeholder ?? (configured ? t`留空保持不变` : t`请输入密钥`)}
					onChange={(event) => onChange(event.currentTarget.value)}
					className="input border-line bg-page text-ink-strong hover:border-ink-weak focus:border-accent w-full border pr-10 outline-none"
				/>
				<button
					type="button"
					aria-label={visible ? t`隐藏密钥` : t`显示密钥`}
					aria-pressed={visible}
					onClick={() => setVisible((prev) => !prev)}
					className="text-ink-weak hover:text-ink-strong absolute right-1 inline-flex size-7 cursor-pointer items-center justify-center rounded-[2px] outline-none focus-visible:outline-2 focus-visible:outline-[var(--c-accent)]"
				>
					{visible ? <EyeOff aria-hidden size={15} /> : <Eye aria-hidden size={15} />}
				</button>
			</div>
			{description && <p className="description text-ink-faint">{description}</p>}
			{error && <p className="field-error text-danger">{error}</p>}
		</div>
	)
}

function JsonObjectField({
	fieldId,
	label,
	description,
	required,
	value,
	disabled,
	error,
	path,
	resetToken,
	onChange,
	onJsonErrorChange,
}: {
	fieldId: string
	label: string
	description?: string
	required: boolean
	value: unknown
	disabled: boolean
	error?: string
	path: string
	resetToken: number
	onChange: (next: unknown) => void
	onJsonErrorChange: (path: string, message: string | undefined) => void
}) {
	const { t } = useLingui()
	const valueJson = useMemo(
		() => JSON.stringify(isPlainObject(value) ? value : {}, null, 2),
		[value],
	)
	const [jsonText, setJsonText] = useState(valueJson)
	const [jsonError, setJsonError] = useState<string | undefined>(undefined)
	const [seenValueJson, setSeenValueJson] = useState(valueJson)
	const [seenResetToken, setSeenResetToken] = useState(resetToken)

	if (seenResetToken !== resetToken || seenValueJson !== valueJson) {
		setSeenResetToken(resetToken)
		setSeenValueJson(valueJson)
		setJsonText(valueJson)
		setJsonError(undefined)
	}

	useEffect(() => {
		onJsonErrorChange(path, jsonError)
		return () => onJsonErrorChange(path, undefined)
	}, [path, jsonError, onJsonErrorChange])

	return (
		<div className="flex flex-col gap-1">
			<label htmlFor={fieldId} className="label">
				{label}
				{required && <span className="text-danger ml-1">*</span>}
			</label>
			<textarea
				id={fieldId}
				rows={4}
				disabled={disabled}
				value={jsonText}
				onChange={(event) => {
					const raw = event.currentTarget.value
					setJsonText(raw)
					if (raw.trim() === '') {
						setJsonError(undefined)
						onChange(undefined)
						return
					}
					try {
						const parsed: unknown = JSON.parse(raw)
						if (!isPlainObject(parsed)) {
							setJsonError(t`需要填写 JSON 对象`)
							return
						}
						setJsonError(undefined)
						setSeenValueJson(JSON.stringify(parsed, null, 2))
						onChange(parsed)
					} catch {
						setJsonError(t`JSON 格式不正确`)
					}
				}}
				className="textarea border-line bg-page text-ink-strong hover:border-ink-weak focus:border-accent w-full border font-mono text-meta outline-none"
			/>
			{description && <p className="description text-ink-faint">{description}</p>}
			{(jsonError ?? error) && <p className="field-error text-danger">{jsonError ?? error}</p>}
		</div>
	)
}

function ArrayField({
	fieldId,
	label,
	description,
	required,
	itemsSchema,
	uiHints,
	value,
	disabled,
	error,
	errors,
	path,
	resetToken,
	onChange,
	onJsonErrorChange,
}: {
	fieldId: string
	label: string
	description?: string
	required: boolean
	itemsSchema?: JsonSchemaProperty
	uiHints?: JsonSchemaProperty['x-ui']
	value: readonly unknown[]
	disabled: boolean
	error?: string
	errors: Readonly<Record<string, string>>
	path: string
	resetToken: number
	onChange: (next: unknown[]) => void
	onJsonErrorChange: (path: string, message: string | undefined) => void
}) {
	const { t } = useLingui()
	const nextKeyRef = useRef(value.length)
	const [rowKeys, setRowKeys] = useState<number[]>(() => value.map((_, index) => index + 1))
	const [jsonError, setJsonError] = useState<string | undefined>(undefined)

	const valueJson = useMemo(() => JSON.stringify(value, null, 2), [value])
	const [jsonText, setJsonText] = useState(valueJson)
	const [seenValueJson, setSeenValueJson] = useState(valueJson)
	const [seenResetToken, setSeenResetToken] = useState(resetToken)

	if (seenResetToken !== resetToken || seenValueJson !== valueJson) {
		setSeenResetToken(resetToken)
		setSeenValueJson(valueJson)
		setJsonText(valueJson)
		setJsonError(undefined)
	}

	useEffect(() => {
		onJsonErrorChange(path, jsonError)
		return () => onJsonErrorChange(path, undefined)
	}, [path, jsonError, onJsonErrorChange])

	if (itemsSchema?.enum && itemsSchema.enum.length > 0) {
		const enumOptions = itemsSchema.enum
		const enumLabels = itemsSchema['x-ui']?.enumLabels ?? uiHints?.enumLabels
		return (
			<fieldset className="flex flex-col gap-2">
				<legend className="label">
					{label}
					{required && <span className="text-danger ml-1">*</span>}
				</legend>
				{description && <p className="description text-ink-faint">{description}</p>}
				<div className="flex flex-wrap gap-x-4 gap-y-2">
					{enumOptions.map((option, index) => {
						const raw = formatEnumOption(option)
						const checked = value.some((item) => Object.is(item, option))
						return (
							<label
								key={raw}
								className="text-ink flex cursor-pointer items-center gap-2 text-meta select-none"
							>
								<input
									type="checkbox"
									checked={checked}
									disabled={disabled}
									onChange={(event) => {
										if (event.currentTarget.checked) {
											onChange(checked ? [...value] : [...value, option])
										} else {
											onChange(value.filter((item) => !Object.is(item, option)))
										}
									}}
									className="size-3.5 accent-[var(--c-accent)]"
								/>
								<span>{enumLabels?.[raw] ?? itemsSchema.enumNames?.[index] ?? raw}</span>
							</label>
						)
					})}
				</div>
				{error && <p className="field-error text-danger">{error}</p>}
			</fieldset>
		)
	}

	const itemType = itemsSchema ? schemaPrimaryType(itemsSchema) : undefined
	const isSimple =
		itemsSchema !== undefined &&
		(itemType === 'string' || itemType === 'number' || itemType === 'integer')
	const isObjectItems =
		itemsSchema !== undefined && itemType === 'object' && itemsSchema.properties !== undefined

	if (!isSimple && !isObjectItems) {
		return (
			<div className="flex flex-col gap-1">
				<label htmlFor={fieldId} className="label">
					{label}
					{required && <span className="text-danger ml-1">*</span>}
				</label>
				<textarea
					id={fieldId}
					rows={4}
					disabled={disabled}
					value={jsonText}
					onChange={(event) => {
						const raw = event.currentTarget.value
						setJsonText(raw)
						try {
							const parsed: unknown = JSON.parse(raw)
							if (!Array.isArray(parsed)) {
								setJsonError(t`需要填写 JSON 数组`)
								return
							}
							setJsonError(undefined)
							setSeenValueJson(JSON.stringify(parsed, null, 2))
							onChange(parsed)
						} catch {
							setJsonError(t`JSON 格式不正确`)
						}
					}}
					className="textarea border-line bg-page text-ink-strong hover:border-ink-weak focus:border-accent w-full border font-mono text-meta outline-none"
				/>
				{description && <p className="description text-ink-faint">{description}</p>}
				{(jsonError ?? error) && <p className="field-error text-danger">{jsonError ?? error}</p>}
			</div>
		)
	}

	const keysForRows =
		rowKeys.length === value.length
			? rowKeys
			: value.map((_, index) => rowKeys[index] ?? index + 10_000)

	const appendRow = () => {
		nextKeyRef.current += 1
		setRowKeys([...keysForRows, nextKeyRef.current])
		onChange([...value, itemsSchema ? defaultForSchema(itemsSchema) : ''])
	}

	const removeRow = (index: number) => {
		setRowKeys(keysForRows.filter((_, i) => i !== index))
		onChange(value.filter((_, i) => i !== index))
	}

	const updateRow = (index: number, nextItem: unknown) => {
		const copy = [...value]
		copy[index] = nextItem
		onChange(copy)
	}

	return (
		<div className="flex flex-col gap-2">
			<div className="flex items-center justify-between gap-2">
				<span className="label">
					{label}
					{required && <span className="text-danger ml-1">*</span>}
				</span>
				<Button type="button" size="sm" tone="secondary" isDisabled={disabled} onPress={appendRow}>
					<Plus aria-hidden size={14} />
					{uiHints?.addLabel ?? <Trans>添加项</Trans>}
				</Button>
			</div>
			{description && <p className="description text-ink-faint -mt-1">{description}</p>}
			{value.length === 0 ? (
				<p className="text-ink-faint text-meta">
					<Trans>暂无条目</Trans>
				</p>
			) : (
				<div className="flex flex-col gap-2">
					{value.map((item, index) => {
						const rowKey = keysForRows[index]
						const itemPath = `${path}.${index}`
						const itemError = errors[itemPath]
						if (isObjectItems && itemsSchema?.properties) {
							const itemObj = isPlainObject(item) ? item : {}
							const itemEntries = orderedEntries(itemsSchema)
							return (
								<div
									key={rowKey}
									className="border-line bg-page/40 flex flex-col gap-2 rounded-[2px] border p-2.5"
								>
									<div className="flex items-center justify-between">
										<span className="text-ink-faint text-micro tabular-nums">
											{uiHints?.itemLabel ? `${uiHints.itemLabel} #${index + 1}` : `#${index + 1}`}
										</span>
										<Button
											type="button"
											size="sm"
											tone="ghost"
											isDisabled={disabled}
											aria-label={t`删除第 ${index + 1} 项`}
											onPress={() => removeRow(index)}
										>
											<Trash2 aria-hidden size={14} />
										</Button>
									</div>
									{itemEntries.map(([childKey, childSchema]) => (
										<SchemaField
											key={`${itemPath}.${childKey}`}
											fieldId={`${fieldId}-${rowKey}-${childKey}`}
											name={childKey}
											path={`${itemPath}.${childKey}`}
											schema={childSchema}
											value={itemObj[childKey]}
											secretValue=""
											secretDraft={new Map()}
											required={(itemsSchema.required ?? []).includes(childKey)}
											disabled={disabled}
											errors={errors}
											configuredSecrets={new Set()}
											resetToken={resetToken}
											onChange={(nestedPath, nextVal) => {
												const relativePrefix = `${itemPath}.`
												const relativePath = nestedPath.startsWith(relativePrefix)
													? nestedPath.slice(relativePrefix.length)
													: childKey
												updateRow(index, setNestedValue(itemObj, relativePath.split('.'), nextVal))
											}}
											onSecretChange={() => {}}
											onJsonErrorChange={onJsonErrorChange}
										/>
									))}
								</div>
							)
						}

						return (
							<div key={rowKey} className="flex flex-col gap-1">
								<div className="flex items-center gap-2">
									{itemType === 'number' || itemType === 'integer' ? (
										<input
											type="number"
											step={itemType === 'integer' ? 1 : 'any'}
											disabled={disabled}
											value={typeof item === 'number' && Number.isFinite(item) ? String(item) : ''}
											aria-label={`${label} #${index + 1}`}
											onChange={(event) => {
												const raw = event.currentTarget.value.trim()
												if (raw === '') {
													updateRow(index, undefined)
													return
												}
												const parsed = Number(raw)
												updateRow(index, Number.isFinite(parsed) ? parsed : undefined)
											}}
											className="input border-line bg-page text-ink-strong hover:border-ink-weak focus:border-accent min-w-0 flex-1 border outline-none"
										/>
									) : (
										<input
											type="text"
											disabled={disabled}
											value={typeof item === 'string' ? item : ''}
											aria-label={`${label} #${index + 1}`}
											onChange={(event) => updateRow(index, event.currentTarget.value)}
											className="input border-line bg-page text-ink-strong hover:border-ink-weak focus:border-accent min-w-0 flex-1 border outline-none"
										/>
									)}
									<Button
										type="button"
										size="sm"
										tone="ghost"
										isDisabled={disabled}
										aria-label={t`删除第 ${index + 1} 项`}
										onPress={() => removeRow(index)}
									>
										<Trash2 aria-hidden size={14} />
									</Button>
								</div>
								{itemError && <p className="field-error text-danger">{itemError}</p>}
							</div>
						)
					})}
				</div>
			)}
			{error && <p className="field-error text-danger">{error}</p>}
		</div>
	)
}
