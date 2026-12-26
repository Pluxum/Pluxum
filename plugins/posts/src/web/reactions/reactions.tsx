import type { PostDto } from '@pluxum/domain'
import { useState } from 'react'
import { Lightbulb, ThumbsUp } from 'lucide-react'
import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { useExtAction, useIsTargetPost, usePostHotkey, useThread, useViewer } from '@pluxum/sdk/web'
import { Button } from '@pluxum/ui'

const EXT_ID = 'forum-reactions'

type Kind = 'like' | 'useful'
type Tally = Readonly<{ count: number; reacted: boolean }>

const NONE: Tally = { count: 0, reacted: false }

function tallyOf(value: unknown): Tally | null {
	if (typeof value === 'object' && value !== null && 'count' in value && 'reacted' in value) {
		const { count, reacted } = value
		if (typeof count === 'number' && typeof reacted === 'boolean') return { count, reacted }
	}
	return null
}

/**
 * The plugin's data on a post: likes at the top level, 「有用」 under `useful`. It crosses the API
 * untyped, so its shape is checked here.
 */
function summaryOf(value: unknown): Readonly<{ like: Tally; useful: Tally }> {
	const useful =
		typeof value === 'object' && value !== null && 'useful' in value ? tallyOf(value.useful) : null
	return { like: tallyOf(value) ?? NONE, useful: useful ?? NONE }
}

const LABELS: Record<
	Kind,
	Readonly<{ on: MessageDescriptor; off: MessageDescriptor; count: MessageDescriptor }>
> = {
	like: { on: msg`取消点赞`, off: msg`点赞`, count: msg`人点赞` },
	useful: { on: msg`取消「有用」`, off: msg`有用`, count: msg`人觉得有用` },
}

/** One reaction's button with its count; while the request is on its way, the state it asks for. */
function ReactionButton({ post, kind, saved }: { post: PostDto; kind: Kind; saved: Tally }) {
	const { i18n } = useLingui()
	const action = useExtAction(EXT_ID)
	const pending: unknown = action.json
	const asked =
		typeof pending === 'object' && pending !== null && 'on' in pending
			? pending.on === true
			: undefined
	const shown: Tally =
		asked === undefined || asked === saved.reacted
			? saved
			: { reacted: asked, count: Math.max(0, saved.count + (asked ? 1 : -1)) }
	const { error } = action
	const labels = LABELS[kind]
	const [popping, setPopping] = useState(false)
	const [countBump, setCountBump] = useState(false)
	const toggle = () => {
		const nextOn = !shown.reacted
		if (nextOn) {
			setPopping(true)
			setCountBump(true)
		} else {
			setPopping(false)
			setCountBump(false)
		}
		action.submit('react', { postId: post.id, kind, on: nextOn })
	}
	// L likes the floor under the pointer (or holding the focus). Every floor registers it; only
	// the target's is on.
	const target = useIsTargetPost(post.number)
	usePostHotkey('post.like', toggle, { enabled: kind === 'like' && target })
	const Icon = kind === 'like' ? ThumbsUp : Lightbulb
	// The like is a bare icon; 「有用」 says what it is, an icon alone would not.
	const showText = kind === 'useful'
	return (
		<>
			<Button
				tone="ghost"
				size="sm"
				aria-pressed={shown.reacted}
				data-reaction-unused={shown.count === 0 ? '' : undefined}
				aria-label={i18n._(shown.reacted ? labels.on : labels.off)}
				{...{ title: i18n._(shown.reacted ? labels.on : labels.off) }}
				className={`${shown.count > 0 ? 'px-2' : showText ? 'sm:px-2 max-sm:button--icon-only' : 'button--icon-only'} ${shown.reacted ? 'text-accent' : 'text-ink-weak'}`}
				onPress={toggle}
			>
				{/* Keep popping until the animation finishes so fast responses never cut it short. */}
				<Icon
					key={shown.reacted ? 'on' : 'off'}
					aria-hidden
					fill={shown.reacted && kind === 'like' ? 'currentColor' : 'none'}
					className={popping ? 'animate-like-pop' : undefined}
					onAnimationEnd={() => setPopping(false)}
				/>
				{showText && (
					// A phone's row has no room for the word; the label still says it.
					<span className="max-sm:hidden">
						<Trans>有用</Trans>
					</span>
				)}
				{shown.count > 0 && (
					<span
						key={shown.count}
						className={`tabular-nums ${countBump ? 'animate-notice-in' : ''}`}
						onAnimationEnd={() => setCountBump(false)}
					>
						{shown.count}
					</span>
				)}
			</Button>
			{error !== undefined && (
				<span role="alert" className="text-danger text-meta">
					{error}
				</span>
			)}
		</>
	)
}

/** Whether a thread's posts offer 「有用」: the plugin says so per thread, by its category. */
function usefulOn(ext: unknown): boolean {
	return typeof ext === 'object' && ext !== null && 'useful' in ext && ext.useful === true
}

/**
 * `post.reactions`: the like button of a post with its count, and 「有用」 (which weighs more in
 * 「热门」) in topics of the categories that have it on. Notes, here or as feed cards, have the
 * like alone.
 */
export function PostReactions({ post }: { post: PostDto }) {
	const { i18n } = useLingui()
	const viewer = useViewer()
	const thread = useThread()?.thread
	const showUseful = thread?.kind === 'topic' && usefulOn(thread.ext[EXT_ID])
	const saved = summaryOf(post.ext[EXT_ID])
	const loggedIn = viewer?.user != null
	if (post.deleted) return null
	// Guests cannot react: show how many did, as text, and nothing at all for none.
	if (!loggedIn) {
		const useful = showUseful ? saved.useful.count : 0
		if (saved.like.count === 0 && useful === 0) return null
		return (
			<p className="text-ink-weak flex items-center gap-3 px-2 text-meta whitespace-nowrap tabular-nums">
				{saved.like.count > 0 && (
					<span className="flex items-center gap-1.5">
						<ThumbsUp aria-hidden size={14} />
						{saved.like.count}
						<span className="sr-only">{i18n._(LABELS.like.count)}</span>
					</span>
				)}
				{useful > 0 && (
					<span className="flex items-center gap-1.5">
						<Lightbulb aria-hidden size={14} />
						<span className="max-sm:hidden">
							<Trans>有用</Trans>
						</span>{' '}
						{useful}
						<span className="sr-only">{i18n._(LABELS.useful.count)}</span>
					</span>
				)}
			</p>
		)
	}
	return (
		<>
			{showUseful && <ReactionButton post={post} kind="useful" saved={saved.useful} />}
			<ReactionButton post={post} kind="like" saved={saved.like} />
		</>
	)
}
