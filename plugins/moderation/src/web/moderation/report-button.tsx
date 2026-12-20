import { useCallback, useEffect, useRef, useState } from 'react'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'

import type { PostDto } from '@pluxum/domain'
import { useExtAction, useViewer } from '@pluxum/sdk/web'
import { Button, FormError, DialogModal, type MenuItem } from '@pluxum/ui'
import { actionOk } from '../action-result.ts'

const EXT_ID = 'forum-moderation'
const REASON_MAX = 500

const PRESET_REASONS = [
	msg`垃圾广告或恶意推广`,
	msg`人身攻击或骚扰`,
	msg`违法或不当内容`,
	msg`恶意灌水或偏离主题`,
] as const

/** `post.actions`: a "举报" item in the post's menu for signed-in members, and its dialog. */
export function ReportAction({
	post,
	setMenuItems,
}: {
	post: PostDto
	setMenuItems: (items: readonly MenuItem[]) => void
}) {
	const { t, i18n } = useLingui()
	const viewer = useViewer()
	const action = useExtAction(EXT_ID)
	const [open, setOpen] = useState(false)
	const [reason, setReason] = useState('')
	const detail = useRef<HTMLTextAreaElement>(null)
	const [picked, setPicked] = useState(0)
	const [acknowledgedData, setAcknowledgedData] = useState<unknown>(undefined)

	const available = viewer?.user != null && !post.deleted
	const submitting = action.busy
	const succeeded = !submitting && actionOk(action.data) === true
	const isOpen = open && !(succeeded && action.data !== acknowledgedData)
	const error =
		action.error !== undefined && action.data !== acknowledgedData ? action.error : undefined

	const latestData = action.data
	const openDialog = useCallback(() => {
		setAcknowledgedData(latestData)
		setReason('')
		setOpen(true)
	}, [latestData])
	useEffect(() => {
		if (!available) {
			setMenuItems([])
			return undefined
		}
		setMenuItems([
			succeeded
				? { id: 'report', label: t`已举报`, disabled: true, onAction: () => undefined }
				: { id: 'report', label: t`举报`, onAction: openDialog },
		])
		return () => setMenuItems([])
	}, [available, succeeded, openDialog, setMenuItems, t])
	// After a preset the caret waits on the line below it.
	useEffect(() => {
		const field = detail.current
		if (picked === 0 || field === null) return
		field.focus()
		field.setSelectionRange(field.value.length, field.value.length)
	}, [picked])

	if (!available) return null

	const close = () => {
		setAcknowledgedData(action.data)
		setOpen(false)
	}

	return (
		<DialogModal
			isOpen={isOpen}
			onOpenChange={(nextOpen) => {
				if (!nextOpen) close()
			}}
			title={<Trans>举报内容</Trans>}
			footer={
				<>
					<Button tone="ghost" onPress={close}>
						<Trans>取消</Trans>
					</Button>
					<Button
						tone="danger"
						isPending={submitting}
						isDisabled={reason.trim().length === 0 || submitting}
						onPress={() => {
							const trimmed = reason.trim()
							if (!trimmed) return
							action.submit('report', { postId: post.id, reason: trimmed })
						}}
					>
						<Trans>提交举报</Trans>
					</Button>
				</>
			}
		>
			<FormError message={error} />
			<div className="flex flex-wrap gap-1.5">
				{PRESET_REASONS.map((descriptor) => {
					const preset = i18n._(descriptor)
					// The reason is the preset on its own line, then what the member adds below it.
					const selected = reason.split('\n')[0]?.trim() === preset
					return (
						<button
							key={preset}
							type="button"
							onClick={() => {
								// Start a new line for the member's own words, so they never run on from the preset.
								setReason(`${preset}\n`)
								setPicked((count) => count + 1)
							}}
							className={`rounded-[2px] border px-2 py-1 text-meta transition-colors ${
								selected
									? 'border-accent bg-selected text-ink-strong font-bold'
									: 'border-line bg-control text-ink hover:border-ink-weak'
							}`}
						>
							{preset}
						</button>
					)
				})}
			</div>
			<label className="flex flex-col gap-1">
				<span className="text-ink-weak text-meta">
					<Trans>原因</Trans>
				</span>
				<textarea
					ref={detail}
					value={reason}
					onChange={(event) => setReason(event.currentTarget.value)}
					maxLength={REASON_MAX}
					rows={3}
					required
					className="border-line bg-page text-ink-strong placeholder:text-ink-weak/60 hover:border-ink-weak focus:border-accent w-full rounded-[2px] border px-2.5 py-2 text-ui leading-relaxed outline-none"
				/>
			</label>
		</DialogModal>
	)
}
