// What concerns modules as a whole: which one draws a replaceable component, and the safety list.

import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import { useRevalidator, useRouteLoaderData } from 'react-router'

import { CORE_MODULE } from '../../lib/admin-modules'
import {
	describeAdminRuntimeError,
	mutateAdminRuntimeJson,
	type AdminPluginRecord,
	type AdminSudoStatus,
} from '../../lib/admin-p4'
import type { PluginSafety } from '../../lib/plugin-safety'
import type { loader as rootLoader } from '../../root'
import { SafetyListPanel } from './plugin-safety'
import { ReplacementChoices } from './replacement-choices'
import { AdminSudoPanel, useAdminSudo } from './sudo-panel'
import { Notice } from '@pluxum/ui'

export interface UpkeepData {
	readonly core: AdminPluginRecord | undefined
	readonly safetyList: PluginSafety['list']
	readonly sudo: AdminSudoStatus
	readonly sudoCallback: string | null
}

export function ModuleUpkeep({ core, safetyList, sudo, sudoCallback }: UpkeepData) {
	const { i18n } = useLingui()
	const revalidator = useRevalidator()
	const forum = useRouteLoaderData<typeof rootLoader>('root')?.meta
	const adminSudo = useAdminSudo(sudo, sudoCallback)
	const [notice, setNotice] = useState<string>()

	return (
		<div className="flex flex-col gap-4">
			<AdminSudoPanel sudo={adminSudo} quiet />
			{notice !== undefined && <Notice tone="success">{notice}</Notice>}
			{core && forum && (
				<ReplacementChoices
					running={forum.extensions}
					choices={forum.replacements}
					onSave={async (replacements) => {
						const result = await mutateAdminRuntimeJson<unknown>(
							`/admin/plugins/${CORE_MODULE}/config`,
							{
								method: 'PUT',
								body: JSON.stringify({
									value: { ...core.configValue, replacements },
									...(typeof core.configRevision === 'number'
										? { expectedRevision: core.configRevision }
										: {}),
								}),
							},
						)
						if (!result.ok) {
							if (result.sudoRequired) adminSudo.requestChallenge()
							return describeAdminRuntimeError(i18n, result)
						}
						await revalidator.revalidate()
						return null
					}}
				/>
			)}
			<SafetyListPanel
				list={safetyList}
				unlocked={adminSudo.status.active}
				onSudoRequired={adminSudo.requestChallenge}
				onChanged={async (message) => {
					setNotice(message)
					await revalidator.revalidate()
				}}
			/>
		</div>
	)
}
