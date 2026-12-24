import { avatarUrlOf, type UserProfileDto } from '@pluxum/domain'
import { ImageUp } from 'lucide-react'
import { useRef, useState } from 'react'
import { useRevalidator } from 'react-router'
import { Trans, useLingui } from '@lingui/react/macro'

import { Button, Panel, SectionLabel, ConfirmDialog } from '@pluxum/ui'
import { base64Of, callAction, formatSize, useUploadLimits } from './shared.ts'

const AVATAR_PIXELS = 256

/**
 * The image cut to a centred square of AVATAR_PIXELS, as WebP where the browser can encode it
 * (PNG otherwise). Avatars show small, so this keeps uploads light; an animated GIF keeps only
 * its first frame.
 */
async function squareAvatar(file: File): Promise<Blob> {
	const bitmap = await createImageBitmap(file)
	try {
		const side = Math.min(bitmap.width, bitmap.height)
		const target = Math.min(AVATAR_PIXELS, side)
		const canvas = document.createElement('canvas')
		canvas.width = target
		canvas.height = target
		const context = canvas.getContext('2d')
		if (context === null) throw new Error('canvas unavailable')
		context.imageSmoothingQuality = 'high'
		context.drawImage(
			bitmap,
			(bitmap.width - side) / 2,
			(bitmap.height - side) / 2,
			side,
			side,
			0,
			0,
			target,
			target,
		)
		const blob =
			(await new Promise<Blob | null>((resolve) => {
				canvas.toBlob(resolve, 'image/webp', 0.9)
			})) ??
			(await new Promise<Blob | null>((resolve) => {
				canvas.toBlob(resolve, 'image/png')
			}))
		if (blob === null) throw new Error('encode failed')
		return blob
	} finally {
		bitmap.close()
	}
}

/** `user.profile.tabs`: changing or removing the avatar, for whoever may edit the profile. */
export function AvatarEditor({ profile }: { profile: UserProfileDto }) {
	const { t, i18n } = useLingui()
	const input = useRef<HTMLInputElement>(null)
	const revalidator = useRevalidator()
	const [busy, setBusy] = useState<'upload' | 'remove' | null>(null)
	const [confirmRemove, setConfirmRemove] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const limits = useUploadLimits()
	if (!profile.can.edit) return null
	const hasAvatar = avatarUrlOf(profile.user) !== undefined
	const userId = profile.user.id
	const maxSize = formatSize(limits.avatarMaxBytes)

	async function run(kind: 'upload' | 'remove', work: () => Promise<string | null>) {
		setError(null)
		setBusy(kind)
		try {
			const failure = await work()
			if (failure === null) await revalidator.revalidate()
			else setError(failure)
		} catch {
			setError(kind === 'upload' ? t`无法读取该图片` : t`操作失败，请重试`)
		} finally {
			setBusy(null)
		}
	}

	function upload(file: File) {
		void run('upload', async () => {
			if (!file.type.startsWith('image/')) return t`请选择图片`
			const image = await squareAvatar(file)
			if (image.size > limits.avatarMaxBytes) {
				return t`头像不能超过 ${maxSize}`
			}
			const result = await callAction(i18n, 'upload-avatar', {
				userId,
				filename: `avatar.${image.type === 'image/webp' ? 'webp' : 'png'}`,
				contentType: image.type,
				dataBase64: await base64Of(image),
			})
			return result.ok ? null : result.error
		})
	}

	async function remove(): Promise<void> {
		setError(null)
		setBusy('remove')
		try {
			const result = await callAction(i18n, 'delete-avatar', { userId })
			if (!result.ok) throw new Error(result.error)
			await revalidator.revalidate()
			setConfirmRemove(false)
		} catch (failure) {
			const message = failure instanceof Error ? failure.message : t`操作失败，请重试`
			setError(message)
			throw new Error(message, { cause: failure })
		} finally {
			setBusy(null)
		}
	}

	return (
		<section aria-labelledby="avatar-heading">
			<SectionLabel>
				<span id="avatar-heading">
					<Trans>头像</Trans>
				</span>
			</SectionLabel>
			<Panel className="flex flex-wrap items-center gap-3 px-4 py-3">
				<p className="text-ink-weak min-w-0 flex-1 basis-48 text-meta">
					<Trans>PNG、JPEG、WebP 或 GIF，不超过 {maxSize}（动图仅保留首帧）</Trans>
				</p>
				<input
					ref={input}
					type="file"
					accept="image/png,image/jpeg,image/webp,image/gif"
					hidden
					onChange={(event) => {
						const file = event.currentTarget.files?.[0]
						event.currentTarget.value = ''
						if (file !== undefined) upload(file)
					}}
				/>
				<div className="flex items-center gap-2">
					{hasAvatar && (
						<Button
							tone="ghost"
							size="sm"
							isPending={busy === 'remove'}
							isDisabled={busy !== null}
							onPress={() => setConfirmRemove(true)}
						>
							<Trans>移除</Trans>
						</Button>
					)}
					<Button
						size="sm"
						isPending={busy === 'upload'}
						isDisabled={busy !== null}
						onPress={() => input.current?.click()}
					>
						<ImageUp aria-hidden />
						{hasAvatar ? t`更换头像` : t`上传头像`}
					</Button>
				</div>
				{error !== null && (
					<p role="alert" className="text-danger w-full text-meta">
						{error}
					</p>
				)}
			</Panel>
			<ConfirmDialog
				isOpen={confirmRemove}
				onOpenChange={setConfirmRemove}
				title={t`移除当前头像？`}
				body={t`移除后将恢复为系统默认头像。`}
				confirmLabel={t`移除`}
				onConfirm={remove}
			/>
		</section>
	)
}
