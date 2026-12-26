// A module's settings form and the saving of it.

import { useLingui } from '@lingui/react/macro'
import { useRevalidator } from 'react-router'
import type { RefObject } from 'react'

import { onFlagOf, effectiveConfig } from '../../lib/admin-modules'
import {
	describeAdminRuntimeError,
	mutateAdminRuntimeJson,
	type AdminPluginRecord,
	type PluginConfigSchema,
} from '../../lib/admin-p4'
import type { BoardChoice } from './board-field'
import {
	PluginConfigForm,
	type PluginConfigSubmitMeta,
	type PluginConfigSubmitResult,
} from './plugin-config-form'
import type { AdminSudoController } from './sudo-panel'

/** The module's schema without its on-flag, which the page's switch stands for. */
function formSchemaOf(plugin: AdminPluginRecord): PluginConfigSchema | undefined {
	const schema = plugin.configSchema
	const flag = onFlagOf(schema)
	if (!schema || flag === undefined) return schema ?? undefined
	const { [flag]: _switch, ...properties } = schema.properties ?? {}
	return { ...schema, properties, required: schema.required?.filter((key) => key !== flag) }
}

export function hasSettings(plugin: AdminPluginRecord): boolean {
	return Object.values(formSchemaOf(plugin)?.properties ?? {}).some(
		(field) => field['x-ui']?.hidden !== true,
	)
}

export function ModuleConfig({
	plugin,
	adminSudo,
	onSaved,
	onDirtyChange,
	draftGetterRef,
	boards,
}: {
	plugin: AdminPluginRecord
	adminSudo: AdminSudoController
	/** Loads the new state after a save, which may reload the page. */
	onSaved: (message: string) => Promise<void>
	onDirtyChange: (dirty: boolean) => void
	draftGetterRef?: RefObject<(() => Record<string, unknown>) | null>
	/** For fields that name boards. */
	boards?: readonly BoardChoice[]
}) {
	const { t, i18n } = useLingui()
	const revalidator = useRevalidator()
	const schema = formSchemaOf(plugin)
	if (!schema) return null
	const flag = onFlagOf(plugin.configSchema)

	const save = async (
		value: Record<string, unknown>,
		meta: PluginConfigSubmitMeta,
	): Promise<PluginConfigSubmitResult> => {
		const result = await mutateAdminRuntimeJson<unknown>(
			`/admin/plugins/${encodeURIComponent(plugin.id)}/config`,
			{
				method: 'PUT',
				body: JSON.stringify({
					value:
						flag === undefined
							? value
							: {
									...value,
									[flag]: effectiveConfig(plugin.configSchema, plugin.configValue)[flag] === true,
								},
					...(typeof meta.revision === 'number' ? { expectedRevision: meta.revision } : {}),
					...(Object.keys(meta.secrets).length > 0 ? { secrets: meta.secrets } : {}),
				}),
			},
		)
		if (!result.ok) {
			if (result.sudoRequired) {
				const retry = meta.retry
				adminSudo.requestChallenge(retry ? () => retry() : undefined)
				return {
					ok: false,
					error: describeAdminRuntimeError(i18n, result),
					sudoRequired: true,
				}
			}
			if (result.code === 'revision_conflict') void revalidator.revalidate()
			return {
				ok: false,
				error: describeAdminRuntimeError(i18n, result, t`保存模块配置失败，请稍后再试`),
				...(result.field ? { field: result.field } : {}),
				...(result.secret ? { secret: result.secret } : {}),
			}
		}
		await onSaved(t`配置已保存`)
		return { ok: true }
	}

	return (
		<PluginConfigForm
			pluginId={plugin.id}
			schema={schema}
			initialValue={plugin.configValue}
			configuredSecrets={plugin.secretKeys}
			revision={plugin.configRevision}
			onSubmit={save}
			onDirtyChange={onDirtyChange}
			draftGetterRef={draftGetterRef}
			boards={boards}
		/>
	)
}
