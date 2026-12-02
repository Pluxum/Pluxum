import type { ThreadDto } from '@pluxum/domain'
import { Eye, EyeOff } from 'lucide-react'
import { useState } from 'react'
import { useRouteLoaderData } from 'react-router'
import { Trans, useLingui } from '@lingui/react/macro'

import { Button } from '../../components/ui/button'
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
export function AnonymousToolbarToggle({ opening, openingKind }: SlotProps['composer.toolbar']) {
	const viewer = useRouteLoaderData<typeof rootLoader>('root')?.meta?.viewer?.user ?? null
	const [enabled, setEnabled] = useState(false)
	if (!opening || openingKind === 'note' || viewer === null) return null
	return (
		<>
			<input type="hidden" name="anonymous" value={enabled ? '1' : ''} />
			<button
				type="button"
				aria-pressed={enabled}
				onClick={() => setEnabled((v) => !v)}
				className={`button button--ghost button--sm ${enabled ? 'composer-tool--active' : 'text-ink-weak'}`}
			>
				<EyeOff aria-hidden />
				{enabled ? <Trans>已设匿名树洞</Trans> : <Trans>匿名树洞</Trans>}
			</button>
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
	const { t } = useLingui()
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
			setError(err instanceof Error && err.message !== '' ? err.message : t`加载失败，请重试`)
		} finally {
			setLoading(false)
		}
	}

	return (
		<div className="px-4 pb-3 lg:px-5">
			<div className="flex items-center gap-2">
				<Button
					size="sm"
					tone="ghost"
					aria-expanded={aliases !== null}
					isPending={loading}
					onPress={loadReveal}
				>
					<Eye aria-hidden />
					{aliases === null ? <Trans>版主审计：查看真身</Trans> : <Trans>收起真身记录</Trans>}
				</Button>
			</div>
			<FormError message={error} />
			<div
				className={`grid transition-[grid-template-rows,opacity] duration-200 ease-[var(--stage-ease)] ${
					aliases !== null ? 'mt-2 grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
				}`}
			>
				<div className="min-h-0 overflow-hidden">
					{aliases !== null && (
						<div className="border-line bg-control/40 rounded-[2px] border p-2.5 text-meta">
							{aliases.length === 0 ? (
								<p className="text-ink-weak">
									<Trans>暂无映射记录</Trans>
								</p>
							) : (
								<ul className="flex flex-col gap-1">
									{aliases.map((item) => (
										<li
											key={item.userId}
											className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5"
										>
											<span className="text-ink-strong shrink-0 font-bold">{item.codename}</span>
											<span className="text-ink-weak min-w-0 truncate">
												{item.displayName} (@{item.handle})
											</span>
										</li>
									))}
								</ul>
							)}
						</div>
					)}
				</div>
			</div>
		</div>
	)
}
