import { Trans, useLingui } from '@lingui/react/macro'
import { useBlocker } from 'react-router'

import { Button } from '../ui/button'
import { FormError } from '../ui/display'
import { ConfirmDialog } from '../ui/overlay'
import { draftBody, useAdminChange, type GrantDraftItem } from '../../lib/admin'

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
	const blocker = useBlocker(
		({ currentLocation, nextLocation }) =>
			count > 0 && currentLocation.pathname !== nextLocation.pathname,
	)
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
			<ConfirmDialog
				isOpen={blocker.state === 'blocked'}
				onOpenChange={(open) => {
					if (!open) blocker.reset?.()
				}}
				title={t`放弃未保存的修改？`}
				confirmLabel={t`放弃`}
				onConfirm={() => {
					onDiscard()
					blocker.proceed?.()
				}}
			/>
		</>
	)
}

/** Save bar wired to `POST /admin/roles/grants` for staged role-grant drafts. */
export function GrantSaveBar({
	draft,
	onReset,
}: {
	draft: ReadonlyMap<string, GrantDraftItem>
	onReset: () => void
}) {
	const change = useAdminChange()
	return (
		<SaveBar
			count={draft.size}
			pending={change.pending === 'save'}
			error={change.error}
			onDiscard={() => {
				onReset()
				change.clearError()
			}}
			onSave={async () => {
				const result = await change.send('save', 'POST', '/admin/roles/grants', draftBody(draft))
				if (result.ok) onReset()
			}}
		/>
	)
}
