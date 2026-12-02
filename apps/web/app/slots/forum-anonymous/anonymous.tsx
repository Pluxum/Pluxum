import type { ThreadDto } from '@pluxum/domain'
import { Eye, EyeOff } from 'lucide-react'
import { useState } from 'react'
import { useRouteLoaderData } from 'react-router'
import { Trans } from '@lingui/react/macro'

import { Button, type ButtonTone } from '../../components/ui/button'
import { FormError, Tag } from '../../components/ui/display'
import { getForumJson } from '../../lib/query'
import { useThreadContext } from '../../lib/thread-context'
import type { loader as rootLoader } from '../../root'
import type { SlotProps } from '../slots'

const EXT_ID = 'forum-anonymous'

type AliasMapping = Readonly<{
	aliasNumber: number
	codename: string
	userId: string
	handle: string
	displayName: string
}>

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null
}

function isAnonymousThread(thread: ThreadDto): boolean {
	const value = thread.ext[EXT_ID]
	return record(value) && value.anonymous === true
}

function parseAliases(raw: unknown): AliasMapping[] {
	if (!record(raw) || !Array.isArray(raw.aliases)) return []
	return raw.aliases.flatMap((entry: unknown) =>
		record(entry) &&
		typeof entry.aliasNumber === 'number' &&
		typeof entry.codename === 'string' &&
		typeof entry.userId === 'string' &&
		typeof entry.handle === 'string' &&
		typeof entry.displayName === 'string'
			? [
					{
						aliasNumber: entry.aliasNumber,
						codename: entry.codename,
						userId: entry.userId,
						handle: entry.handle,
						displayName: entry.displayName,
					},
				]
			: [],
	)
}

/** `composer.toolbar`: lets an opening post opt into per-thread anonymous aliases. */
export function AnonymousToolbarToggle({ opening }: SlotProps['composer.toolbar']) {
	const [enabled, setEnabled] = useState(false)
	if (!opening) return null
	const tone: ButtonTone = enabled ? 'primary' : 'ghost'
	return (
		<>
			<input type="hidden" name="anonymous" value={enabled ? '1' : ''} />
			<Button size="sm" tone={tone} onPress={() => setEnabled((v) => !v)}>
				<EyeOff aria-hidden size={14} />
				{enabled ? <Trans>已设匿名树洞</Trans> : <Trans>匿名树洞</Trans>}
			</Button>
		</>
	)
}

/** `thread.badges`: marks an anonymous treehole thread. */
export function AnonymousBadge({ thread, tagClassName }: SlotProps['thread.badges']) {
	if (!isAnonymousThread(thread)) return null
	return (
		<Tag icon={EyeOff} className={tagClassName}>
			<Trans>匿名树洞</Trans>
		</Tag>
	)
}

/** `post.footer`: lets authorized moderators inspect real author identities on an anonymous thread. */
export function AnonymousRevealFooter({ post }: SlotProps['post.footer']) {
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer
	const context = useThreadContext()
	const [aliases, setAliases] = useState<AliasMapping[] | null>(null)
	const [loading, setLoading] = useState(false)
	const [error, setError] = useState<string | undefined>(undefined)

	const canReveal =
		viewer !== undefined &&
		(viewer.permissions.includes('anonymous.reveal') ||
			viewer.roles.includes('moderator') ||
			viewer.roles.includes('admin'))

	if (post.number !== 1 || context === null || !isAnonymousThread(context.thread) || !canReveal) {
		return null
	}

	const loadReveal = async () => {
		if (aliases !== null) {
			setAliases(null)
			return
		}
		setLoading(true)
		setError(undefined)
		try {
			const data = await getForumJson(
				`/ext/${EXT_ID}/reveal?threadId=${encodeURIComponent(context.thread.id)}`,
			)
			setAliases(parseAliases(data))
		} catch (err) {
			setError(err instanceof Error ? err.message : 'Failed to reveal')
		} finally {
			setLoading(false)
		}
	}

	return (
		<div className="px-4 pb-3 lg:px-5">
			<div className="flex items-center gap-2">
				<Button size="sm" tone="ghost" isPending={loading} onPress={loadReveal}>
					<Eye aria-hidden size={13} />
					{aliases === null ? <Trans>版主审计：查看真身</Trans> : <Trans>收起真身记录</Trans>}
				</Button>
			</div>
			<FormError message={error} />
			{aliases !== null && (
				<div className="border-line bg-control/40 mt-2 rounded-[2px] border p-2.5 text-meta">
					{aliases.length === 0 ? (
						<p className="text-ink-weak">
							<Trans>暂无映射记录</Trans>
						</p>
					) : (
						<ul className="flex flex-col gap-1">
							{aliases.map((item) => (
								<li key={item.userId} className="flex items-center justify-between gap-2">
									<span className="text-ink-strong font-medium">{item.codename}</span>
									<span className="text-ink-weak">
										{item.displayName} (@{item.handle})
									</span>
								</li>
							))}
						</ul>
					)}
				</div>
			)}
		</div>
	)
}
