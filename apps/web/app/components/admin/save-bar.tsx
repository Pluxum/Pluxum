import type { AdminRolesDto } from '@pluxum/domain'
import { Trans, useLingui } from '@lingui/react/macro'
import { useState } from 'react'

import { Button, FormError } from '@pluxum/ui'
import {
	draftBody,
	scopeName,
	useAdminChange,
	useAdminNames,
	type GrantDraftItem,
} from '../../lib/admin'
import { LeaveGuard } from '../leave-guard'
import { permissionNodeLabel } from '../../lib/permission-labels'

/**
 * Unsaved changes: a bar at the foot of the pane with save and discard, and a question before
 * leaving the page with them.
 */
export function SaveBar({
	count,
	pending,
	error,
	onSave,
	onDiscard,
}: {
	count: number
	pending: boolean
	error: string | undefined
	onSave: () => void | Promise<void>
	onDiscard: () => void
}) {
	const { t } = useLingui()
	return (
		<>
			{count > 0 && (
				<div className="border-line bg-page sticky bottom-0 z-10 mt-4 lg:-bottom-8 flex flex-col gap-2 border-t py-3">
					<FormError message={error} />
					<div className="flex items-center justify-end gap-2">
						<span className="text-ink-weak mr-auto text-meta tabular-nums">{t`${count} 项未保存`}</span>
						<Button tone="ghost" isDisabled={pending} onPress={onDiscard}>
							<Trans>放弃</Trans>
						</Button>
						<Button tone="primary" isPending={pending} onPress={() => void onSave()}>
							<Trans>保存</Trans>
						</Button>
					</div>
				</div>
			)}
			<LeaveGuard dirty={count > 0} onDiscard={onDiscard} />
		</>
	)
}

/** Save bar wired to `POST /admin/roles/grants` for staged role-grant drafts. */
export function GrantSaveBar({
	view,
	draft,
	onReset,
}: {
	view: AdminRolesDto
	draft: ReadonlyMap<string, GrantDraftItem>
	onReset: () => void
}) {
	const { t, i18n } = useLingui()
	const names = useAdminNames(view)
	const change = useAdminChange()
	// The one change that was refused; none of them was saved.
	const [refused, setRefused] = useState<Readonly<Record<string, unknown>>>({})
	const { roleId, node, categoryId } = refused
	let error = change.error
	if (error !== undefined && typeof roleId === 'string' && typeof node === 'string') {
		const role = names.role(roleId)
		const scope = scopeName(i18n, typeof categoryId === 'string' ? categoryId : null, names)
		const declared = view.groups.flatMap((group) => group.nodes)
		const matched = declared.find((item) => item.node === node)
		const permission = matched ? permissionNodeLabel(i18n, matched) : node
		const reason = error
		error = t`「${role}」的「${permission}」（${scope}）：${reason}`
	}
	return (
		<SaveBar
			count={draft.size}
			pending={change.pending === 'save'}
			error={error}
			onDiscard={() => {
				onReset()
				change.clearError()
			}}
			onSave={async () => {
				const result = await change.send('save', 'POST', '/admin/roles/grants', draftBody(draft))
				if (result.ok) onReset()
				else setRefused(result.params)
			}}
		/>
	)
}
