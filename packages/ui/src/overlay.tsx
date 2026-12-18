import { AlertDialog, Dropdown, Modal } from '@heroui/react'
import type { LucideIcon } from 'lucide-react'
import { Ellipsis } from 'lucide-react'
import { Fragment, useEffect, useRef, useState } from 'react'
import { useFetcher } from 'react-router'
import { Trans } from '@lingui/react/macro'

import { Button, type ButtonSize, type ButtonTone } from './button.tsx'
import { FormError } from './display.tsx'
import { KeyboardScope } from './keyboard-scope.tsx'

export type MenuItem = Readonly<{
	id: string
	label: string
	icon?: LucideIcon
	danger?: boolean
	/** Visual grouping inside ActionMenu: dividers are inserted between adjacent groups. */
	group?: 'primary' | 'extend' | 'danger'
	/** Shown greyed out, e.g. an action already taken ("已举报"). */
	disabled?: boolean
	onAction: () => void
}>

/**
 * An overflow menu ("…") of actions on one thing. Renders nothing when there are no actions.
 * Supports optional visual groups and subtle icons.
 */
export function ActionMenu({
	label,
	items,
	size = 'sm',
}: {
	label: string
	items: readonly MenuItem[]
	size?: ButtonSize
}) {
	if (items.length === 0) return null
	const groupOf = (item: MenuItem): NonNullable<MenuItem['group']> =>
		item.group ?? (item.danger ? 'danger' : 'primary')

	return (
		<Dropdown>
			<Dropdown.Trigger
				aria-label={label}
				className={`button button--ghost button--icon-only button--${size} hover-reveal`}
			>
				<Ellipsis aria-hidden />
			</Dropdown.Trigger>
			<Dropdown.Popover placement="bottom end" className="min-w-36">
				<KeyboardScope>
					<Dropdown.Menu
						onAction={(key) => items.find((item) => item.id === key)?.onAction()}
						disabledKeys={items.filter((item) => item.disabled === true).map((item) => item.id)}
						aria-label={label}
					>
						{items.map((item, index) => {
							const prev = index > 0 ? items[index - 1] : undefined
							const showDivider = prev !== undefined && groupOf(prev) !== groupOf(item)
							return (
								<Fragment key={item.id}>
									{showDivider && (
										<li role="separator" aria-hidden className="border-line my-1 border-t" />
									)}
									<Dropdown.Item
										id={item.id}
										textValue={item.label}
										variant={item.danger ? 'danger' : 'default'}
										// The variant alone leaves the text in the menu's colour; a destructive item reads as one,
										// blended toward the strong ink so it stays legible on the dark themes' panels.
										className={
											item.danger
												? 'text-[color-mix(in_srgb,var(--c-danger)_55%,var(--c-text-strong))]'
												: undefined
										}
									>
										{item.icon !== undefined && (
											<item.icon
												aria-hidden
												size={14}
												className={item.danger ? undefined : 'text-ink-weak'}
											/>
										)}
										{item.label}
									</Dropdown.Item>
								</Fragment>
							)
						})}
					</Dropdown.Menu>
				</KeyboardScope>
			</Dropdown.Popover>
		</Dropdown>
	)
}

/**
 * Asks before a potentially destructive or irreversible action. Supports either route-action
 * `fields` (submitted with pending + error feedback until completion) or a custom `onConfirm`
 * callback. Lazy-mounts the dialog body when closed unless kept controlled.
 */
type ConfirmDialogProps = {
	isOpen: boolean
	onOpenChange: (open: boolean) => void
	title: string
	body?: React.ReactNode
	confirmLabel: string
	confirmTone?: Extract<ButtonTone, 'danger' | 'primary' | 'secondary'>
	fields?: Readonly<Record<string, string>>
	action?: string
	onConfirm?: () => void | Promise<void>
	isPending?: boolean
	error?: string
}

/**
 * Confirmation modal before destructive or sensitive actions: supports both fetcher-backed form
 * submissions (keeping the dialog open and rendering returned `error` until `{ error: undefined }`
 * succeeds) and async/sync `onConfirm` callbacks. Lazy-mounted when closed.
 */
export function ConfirmDialog(props: ConfirmDialogProps) {
	if (!props.isOpen) return null
	return <ConfirmDialogInner {...props} />
}

function ConfirmDialogInner({
	onOpenChange,
	title,
	body,
	confirmLabel,
	confirmTone = 'danger',
	fields,
	action,
	onConfirm,
	isPending: externalPending,
	error: externalError,
}: ConfirmDialogProps) {
	const fetcher = useFetcher<{ ok?: boolean; error?: string }>()
	const [callbackPending, setCallbackPending] = useState(false)
	const [callbackError, setCallbackError] = useState<string | undefined>(undefined)
	const wasSubmittingRef = useRef(false)

	const fetcherBusy = fields !== undefined && fetcher.state !== 'idle'
	const busy = externalPending === true || fetcherBusy || callbackPending
	const fetcherError =
		fields !== undefined && fetcher.state === 'idle' && fetcher.data?.error !== undefined
			? fetcher.data.error
			: undefined
	const shownError = externalError ?? fetcherError ?? callbackError

	useEffect(() => {
		if (fields === undefined) return
		if (fetcher.state !== 'idle') {
			wasSubmittingRef.current = true
			return
		}
		if (wasSubmittingRef.current) {
			wasSubmittingRef.current = false
			if (fetcher.data?.error === undefined && fetcher.data?.ok !== false) {
				onOpenChange(false)
			}
		}
	}, [fields, fetcher.state, fetcher.data, onOpenChange])

	const submit = async () => {
		if (busy) return
		if (onConfirm !== undefined) {
			setCallbackError(undefined)
			const ret = onConfirm()
			if (ret instanceof Promise) {
				setCallbackPending(true)
				try {
					await ret
					onOpenChange(false)
				} catch (caught) {
					setCallbackError(
						caught instanceof Error && caught.message !== '' ? caught.message : undefined,
					)
				} finally {
					setCallbackPending(false)
				}
			} else if (externalPending === undefined) {
				onOpenChange(false)
			}
			return
		}
		if (fields !== undefined) {
			wasSubmittingRef.current = true
			void fetcher.submit(fields, { method: 'post', ...(action !== undefined ? { action } : {}) })
		}
	}

	return (
		<AlertDialog
			isOpen
			onOpenChange={(next) => {
				if (!busy) onOpenChange(next)
			}}
		>
			<AlertDialog.Backdrop isDismissable={!busy} isKeyboardDismissDisabled={busy}>
				<AlertDialog.Container size="sm">
					<AlertDialog.Dialog>
						<KeyboardScope>
							<AlertDialog.Header>
								<AlertDialog.Heading className="text-ink-strong text-heading font-bold">
									{title}
								</AlertDialog.Heading>
							</AlertDialog.Header>
							{(body !== undefined || shownError !== undefined) && (
								<AlertDialog.Body className="flex flex-col gap-3 text-ink">
									<FormError message={shownError} />
									{body !== undefined && <div>{body}</div>}
								</AlertDialog.Body>
							)}
							<AlertDialog.Footer className="flex justify-end gap-2">
								<Button tone="ghost" isDisabled={busy} onPress={() => onOpenChange(false)}>
									<Trans>取消</Trans>
								</Button>
								<Button tone={confirmTone} isPending={busy} onPress={() => void submit()}>
									{confirmLabel}
								</Button>
							</AlertDialog.Footer>
						</KeyboardScope>
					</AlertDialog.Dialog>
				</AlertDialog.Container>
			</AlertDialog.Backdrop>
		</AlertDialog>
	)
}

/**
 * Standard modal shell (`Modal` + `Backdrop` + `Container` + `Dialog` + `KeyboardScope` +
 * `Header`/`Heading`, optional `Body` and `Footer`). Passing `onSubmit` wraps the dialog content
 * in a `<form>`; passing `wrap` lets callers wrap in a React Router `<Form>` or custom container.
 */
export function DialogModal({
	isOpen,
	onOpenChange,
	size = 'sm',
	title,
	headerAction,
	bodyClassName = 'flex flex-col gap-3',
	footer,
	footerClassName = 'flex justify-end gap-2',
	onSubmit,
	wrap,
	children,
}: {
	isOpen: boolean
	onOpenChange: (open: boolean) => void
	size?: 'sm' | 'md' | 'lg'
	title: React.ReactNode
	headerAction?: React.ReactNode
	bodyClassName?: string
	footer?: React.ReactNode
	footerClassName?: string
	onSubmit?: React.FormEventHandler<HTMLFormElement>
	wrap?: (content: React.ReactNode) => React.ReactNode
	children?: React.ReactNode
}) {
	const inner = (
		<>
			<Modal.Header
				className={
					headerAction !== undefined ? 'flex items-center justify-between gap-2' : undefined
				}
			>
				<Modal.Heading className="text-ink-strong text-heading font-bold">{title}</Modal.Heading>
				{headerAction}
			</Modal.Header>
			{children !== undefined && children !== null && children !== false && (
				<Modal.Body className={bodyClassName}>{children}</Modal.Body>
			)}
			{footer !== undefined && <Modal.Footer className={footerClassName}>{footer}</Modal.Footer>}
		</>
	)
	const content =
		onSubmit !== undefined ? (
			<form onSubmit={onSubmit} className="flex flex-col gap-3">
				{inner}
			</form>
		) : wrap !== undefined ? (
			wrap(inner)
		) : (
			inner
		)
	return (
		<Modal isOpen={isOpen} onOpenChange={onOpenChange}>
			<Modal.Backdrop isKeyboardDismissDisabled={false}>
				<Modal.Container size={size}>
					<Modal.Dialog>
						<KeyboardScope>{content}</KeyboardScope>
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	)
}

/** Single-button error alert dialog for failed non-form actions (menu items, toggles). */
export function ErrorDialog({
	isOpen,
	onClose,
	title,
	error,
}: {
	isOpen: boolean
	onClose: () => void
	title: React.ReactNode
	error: string | undefined
}) {
	if (!isOpen || error === undefined) return null
	return (
		<AlertDialog
			isOpen
			onOpenChange={(next) => {
				if (!next) onClose()
			}}
		>
			<AlertDialog.Backdrop isKeyboardDismissDisabled={false}>
				<AlertDialog.Container size="sm">
					<AlertDialog.Dialog>
						<KeyboardScope>
							<AlertDialog.Header>
								<AlertDialog.Heading className="text-ink-strong text-heading font-bold">
									{title}
								</AlertDialog.Heading>
							</AlertDialog.Header>
							<AlertDialog.Body>
								<FormError message={error} />
							</AlertDialog.Body>
							<AlertDialog.Footer className="flex justify-end">
								<Button tone="primary" onPress={onClose}>
									<Trans>知道了</Trans>
								</Button>
							</AlertDialog.Footer>
						</KeyboardScope>
					</AlertDialog.Dialog>
				</AlertDialog.Container>
			</AlertDialog.Backdrop>
		</AlertDialog>
	)
}
