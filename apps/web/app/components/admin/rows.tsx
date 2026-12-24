import { Trans, useLingui } from '@lingui/react/macro'
import { useState, type ReactNode } from 'react'

import { expiryIso, expiryOf, type Expiry } from '../../lib/admin'
import { Button, Panel, Timestamp, ConfirmDialog } from '@pluxum/ui'
import { ExpiryPicker } from './fields'

/** A list of things as rows of one panel; `empty` shows instead when there are none. */
export function Rows({ empty, children }: { empty?: string; children: ReactNode[] }) {
	if (children.length === 0 && empty !== undefined) {
		return <p className="text-ink-weak py-2 text-meta">{empty}</p>
	}
	return (
		<Panel as="ul" className="divide-line-soft divide-y">
			{children}
		</Panel>
	)
}

export const ROW = 'flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5'

/**
 * Something held for good or until a time (a role, an account grant): what it is, when it lapses,
 * and taking it away after a question. `onExpiry` also lets the time be changed. Without either it
 * is only shown.
 */
export function HeldRow({
	children,
	expiresAt,
	question,
	removeLabel,
	onRemove,
	onExpiry,
}: {
	children: ReactNode
	expiresAt: string | null
	/** Title of the confirmation. */
	question: string
	removeLabel: string
	/** Throws with the reason when refused. */
	onRemove?: (() => Promise<void>) | undefined
	onExpiry?: ((expiresAt: string | null) => Promise<boolean>) | undefined
}) {
	const { t } = useLingui()
	const [confirming, setConfirming] = useState(false)
	const [editing, setEditing] = useState<Expiry | null>(null)
	const [saving, setSaving] = useState(false)
	const next = editing === null ? undefined : expiryIso(editing)
	return (
		<li className={ROW}>
			<div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">{children}</div>
			{editing === null ? (
				<>
					<span className="text-ink-faint text-micro tabular-nums">
						{expiresAt === null ? (
							<Trans>永久</Trans>
						) : (
							<>
								<Trans>到期</Trans> <Timestamp iso={expiresAt} />
							</>
						)}
					</span>
					<div className="flex gap-1">
						{onExpiry !== undefined && (
							<Button size="sm" tone="ghost" onPress={() => setEditing(expiryOf(expiresAt))}>
								<Trans>期限</Trans>
							</Button>
						)}
						{onRemove !== undefined && (
							<Button size="sm" tone="ghost" onPress={() => setConfirming(true)}>
								{removeLabel}
							</Button>
						)}
					</div>
				</>
			) : (
				<div className="flex flex-wrap items-center gap-2">
					<ExpiryPicker value={editing} onChange={setEditing} />
					<Button
						size="sm"
						tone="primary"
						isPending={saving}
						isDisabled={next === undefined}
						onPress={async () => {
							if (next === undefined || onExpiry === undefined) return
							setSaving(true)
							const saved = await onExpiry(next)
							setSaving(false)
							if (saved) setEditing(null)
						}}
					>
						<Trans>保存</Trans>
					</Button>
					<Button size="sm" tone="ghost" onPress={() => setEditing(null)}>
						<Trans>取消</Trans>
					</Button>
				</div>
			)}
			{onRemove !== undefined && (
				<ConfirmDialog
					isOpen={confirming}
					onOpenChange={setConfirming}
					title={question}
					confirmLabel={removeLabel || t`确认`}
					onConfirm={onRemove}
				/>
			)}
		</li>
	)
}
