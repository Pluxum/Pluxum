import { Button, Group, SegmentedControl, Stack, Text } from '@mantine/core'
import type { PluginNodeAddress } from '@pluxel/core'
import type {
	ConfigPatch,
	ConfigPresentationPlanV3,
	ConfigResult,
	ConfigResultOk,
	ConfigValidationErrors,
	RuntimeManagementClient,
} from '@pluxel/services/management/client'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import {
	AutoForm,
	buildEditableConfigPatch,
	prepareEditableConfigFields,
	type AutoFormOptions,
} from 'valibot-form/web'

type Section = ConfigPresentationPlanV3['sections'][number]
type Snapshot = Extract<ConfigResult, { managedRevision: string; managedInput: unknown }>
type Feedback = Readonly<{ tone: 'ok' | 'warn' | 'error'; lines: readonly string[] }>

const EMPTY: Record<string, unknown> = {}

/** The generic config form: the Host's presentation plan rendered by valibot-form, saved as a patch. */
export function ConfigEditor({
	client,
	address,
	route,
}: {
	client: RuntimeManagementClient
	address: PluginNodeAddress
	route: string
}) {
	const queryClient = useQueryClient()
	const sections = useQuery({
		queryKey: ['presentation', route],
		staleTime: Number.POSITIVE_INFINITY,
		queryFn: async () => {
			const result = await client.config.presentation(address)
			if (result.ok) return result.plan.sections.filter((section) => section.fields.length > 0)
			if (result.code === 'presentation_not_found') return []
			throw new Error(result.message)
		},
	})
	const config = useQuery({
		queryKey: ['config', route],
		queryFn: async (): Promise<Snapshot | null> => {
			const result = await client.config.get(address)
			if (result.ok || result.code === 'validation_failed') return result
			if (result.code === 'config_not_found') return null
			throw new Error(result.message)
		},
	})
	const [activeKey, setActiveKey] = useState<string>()
	const [feedback, setFeedback] = useState<Feedback>()

	if (!sections.data || config.data === undefined) {
		const error = sections.error ?? config.error
		return error ? <Text c="red">{error.message}</Text> : null
	}
	if (sections.data.length === 0 || !config.data) return null

	const snapshot = config.data
	const items = sections.data.map((section) => ({ key: sectionLabel(section), section }))
	const active = items.find((item) => item.key === activeKey) ?? items[0]

	const save = async (patch: ConfigPatch) => {
		setFeedback(undefined)
		try {
			const result = await client.config.patch(address, patch, {
				expectedManagedRevision: snapshot.managedRevision,
			})
			setFeedback(saveFeedback(result))
		} catch {
			// The connection went away mid-call: the outcome is unknown, so reread rather than retry.
			setFeedback({ tone: 'warn', lines: ['未收到回执，以当前配置为准'] })
		}
		await queryClient.invalidateQueries({ queryKey: ['config', route] })
		await queryClient.invalidateQueries({ queryKey: ['catalog'] })
	}

	return (
		<Stack gap="md">
			<Group justify="space-between" align="center">
				<Text fw={600}>配置</Text>
				{items.length > 1 ? (
					<SegmentedControl
						size="xs"
						value={active.key}
						onChange={setActiveKey}
						data={items.map((item) => item.key)}
					/>
				) : null}
			</Group>
			{!snapshot.ok ? <Text c="red">{snapshot.message}</Text> : null}
			{snapshot.readonly ? <Text c="dimmed">配置只读</Text> : null}
			{snapshot.shadowedPaths.length > 0 ? <Text c="dimmed">部分值被应用声明覆盖</Text> : null}
			<fieldset disabled={snapshot.readonly} className="config-fieldset">
				<SectionForm
					// A saved revision becomes the new baseline, so the form starts over from it.
					key={`${route}\u0000${active.key}\u0000${snapshot.managedRevision}`}
					section={active.section}
					saved={recordAtPath(snapshot.managedInput ?? EMPTY, active.section.path)}
					onSave={save}
				/>
			</fieldset>
			{feedback ? (
				<Stack gap={2}>
					{feedback.lines.map((line) => (
						<Text
							key={line}
							size="sm"
							c={feedback.tone === 'ok' ? 'teal' : feedback.tone === 'warn' ? 'yellow' : 'red'}
						>
							{line}
						</Text>
					))}
				</Stack>
			) : null}
		</Stack>
	)
}

function SectionForm({
	section,
	saved,
	onSave,
}: {
	section: Section
	saved: Record<string, unknown>
	onSave: (patch: ConfigPatch) => Promise<void>
}) {
	const fields = useMemo(
		() => prepareEditableConfigFields(section.fields, saved),
		[section.fields, saved],
	)
	const options = useMemo(
		() =>
			({
				defaultValues: saved,
				canSubmitWhenInvalid: true,
				onSubmit: async ({ value }) => {
					const patch = buildEditableConfigPatch(section.fields, value, saved)
					if (!patch.set && !patch.remove?.length) return
					await onSave(atPath(section.path, patch))
				},
			}) satisfies AutoFormOptions<Record<string, unknown>>,
		[onSave, saved, section],
	)
	return (
		<AutoForm fields={fields} formOpts={options}>
			<AutoForm.Fields />
			<AutoForm.Actions>
				{({ submit, reset, dirty, submitting }) => (
					<Group gap="xs" mt="md">
						<Button size="sm" disabled={!dirty} loading={submitting} onClick={() => void submit()}>
							保存
						</Button>
						<Button
							size="sm"
							variant="default"
							disabled={!dirty || submitting}
							onClick={() => reset()}
						>
							撤销
						</Button>
					</Group>
				)}
			</AutoForm.Actions>
		</AutoForm>
	)
}

function saveFeedback(outcome: ConfigResult): Feedback {
	if (!outcome.ok) {
		return {
			tone: 'error',
			lines:
				outcome.code === 'validation_failed'
					? validationLines(outcome.errors)
					: [outcome.code === 'revision_conflict' ? '配置已被其他人修改，已刷新' : outcome.message],
		}
	}
	return appliedFeedback(outcome)
}

function appliedFeedback(result: ConfigResultOk): Feedback {
	if (result.persistence.status === 'unchanged') return { tone: 'ok', lines: ['没有变化'] }
	if (result.application === 'saved-not-applied') {
		return {
			tone: 'warn',
			lines: [`已保存，未生效：${result.applyFailure?.message ?? '插件未采用'}`],
		}
	}
	if (result.application === 'deferred') return { tone: 'ok', lines: ['已保存，启动后生效'] }
	return { tone: 'ok', lines: ['已保存'] }
}

function validationLines(errors: ConfigValidationErrors): string[] {
	const lines = Object.values(errors).flatMap((fields) =>
		Object.entries(fields).flatMap(([path, issues]) =>
			issues.map((issue) => (path ? `${path}：${issue.message}` : issue.message)),
		),
	)
	return lines.length > 0 ? [...new Set(lines)] : ['校验失败']
}

function sectionLabel(section: Section): string {
	return section.path.length === 0 ? '常规' : section.path.join(' / ')
}

function atPath(path: readonly string[], patch: ConfigPatch): ConfigPatch {
	if (path.length === 0) return patch
	let set: Record<string, unknown> | undefined = patch.set
	for (const segment of path.toReversed()) if (set) set = { [segment]: set }
	return {
		...(set ? { set } : {}),
		...(patch.remove?.length ? { remove: patch.remove.map((item) => [...path, ...item]) } : {}),
	}
}

function recordAtPath(record: Readonly<Record<string, unknown>>, path: readonly string[]) {
	let value: unknown = record
	for (const segment of path) {
		value = isRecord(value) && Object.hasOwn(value, segment) ? value[segment] : undefined
	}
	return isRecord(value) ? value : EMPTY
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}
