import { X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useLingui } from '@lingui/react/macro'

import { UserAvatar } from '@pluxum/sdk/web'

import type { MessageUser } from './types.ts'

/** The value once it has stayed the same for `wait` ms. */
function useSettled<T>(value: T, wait: number): T {
	const [settled, setSettled] = useState(value)
	useEffect(() => {
		const timer = setTimeout(() => setSettled(value), wait)
		return () => clearTimeout(timer)
	}, [value, wait])
	return settled
}

/** Name suggestions come from Pluxum Mentions; without it, a typed handle is taken as it is. */
async function suggest(query: string, signal: AbortSignal): Promise<MessageUser[] | null> {
	try {
		const response = await fetch(
			`/api/forum/ext/forum-mentions/suggest?q=${encodeURIComponent(query)}`,
			{
				headers: { accept: 'application/json' },
				signal,
			},
		)
		if (!response.ok) return null
		const body: unknown = await response.json()
		if (
			typeof body !== 'object' ||
			body === null ||
			!('items' in body) ||
			!Array.isArray(body.items)
		) {
			return null
		}
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- forum-mentions answers {id, handle, displayName} items, checked by the API.
		return body.items as MessageUser[]
	} catch {
		return null
	}
}

/** Picks people by name or handle; `exclude` (the viewer, current members) are not offered. */
export function PeoplePicker({
	picked,
	onChange,
	exclude,
	max,
}: {
	picked: readonly MessageUser[]
	onChange: (next: MessageUser[]) => void
	exclude: readonly string[]
	max: number
}) {
	const { t } = useLingui()
	const [query, setQuery] = useState('')
	// The suggestions and the text they answer; stale ones (for other text) are not shown.
	const [answered, setAnswered] = useState<
		Readonly<{ typed: string; found: MessageUser[] | null }>
	>({
		typed: '',
		found: [],
	})
	const typedNow = query.trim().replace(/^@/, '')
	const isLoadingSuggestions = typedNow !== '' && answered.typed !== typedNow
	const options = typedNow === '' ? [] : answered.typed === typedNow ? answered.found : []
	const [activeIdx, setActiveIdx] = useState(0)

	// Asks once the typing pauses; answers for older text are dropped above.
	const settled = useSettled(typedNow, 150)
	useEffect(() => {
		if (settled === '') return undefined
		const controller = new AbortController()
		void (async () => {
			const found = await suggest(settled, controller.signal)
			if (!controller.signal.aborted) setAnswered({ typed: settled, found })
		})()
		return () => controller.abort()
	}, [settled])

	const hidden = new Set([...exclude, ...picked.map((user) => user.id)])
	const shown = (options ?? []).filter((user) => !hidden.has(user.id))
	const clampedIdx = shown.length === 0 ? 0 : Math.min(activeIdx, shown.length - 1)
	const full = picked.length >= max

	const add = (user: MessageUser) => {
		if (full || hidden.has(user.id)) return
		if (picked.some((u) => u.handle === user.handle || u.id === user.id)) return
		onChange([...picked, user])
		setQuery('')
		setActiveIdx(0)
	}

	return (
		<div className="flex flex-col gap-2">
			{picked.length > 0 && (
				<ul className="flex flex-wrap gap-1.5">
					{picked.map((user) => (
						<li
							key={user.id}
							className="border-line bg-control text-ink-strong inline-flex items-center gap-1 rounded-[2px] border py-0.5 pr-1 pl-2 text-meta"
						>
							{user.displayName}
							<button
								type="button"
								aria-label={t`移除 ${user.displayName}`}
								className="text-ink-weak hover:text-ink-strong inline-flex min-h-6 min-w-6 cursor-pointer items-center justify-center p-1"
								onClick={() => onChange(picked.filter((other) => other.id !== user.id))}
							>
								<X aria-hidden size={12} />
							</button>
						</li>
					))}
				</ul>
			)}
			<input
				type="text"
				value={query}
				disabled={full}
				role="combobox"
				aria-expanded={shown.length > 0}
				aria-controls="people-picker-list"
				aria-activedescendant={shown.length > 0 ? `people-picker-option-${clampedIdx}` : undefined}
				placeholder={t`输入昵称或用户名`}
				aria-label={t`添加成员`}
				onChange={(event) => {
					setQuery(event.currentTarget.value)
					setActiveIdx(0)
				}}
				onKeyDown={(event) => {
					if (event.nativeEvent.isComposing) return
					if (event.key === 'ArrowDown' && shown.length > 0) {
						event.preventDefault()
						setActiveIdx((cur) => (cur + 1) % shown.length)
						return
					}
					if (event.key === 'ArrowUp' && shown.length > 0) {
						event.preventDefault()
						setActiveIdx((cur) => (cur - 1 + shown.length) % shown.length)
						return
					}
					if (event.key === 'Escape' && query !== '') {
						event.preventDefault()
						setQuery('')
						return
					}
					if (event.key !== 'Enter') return
					event.preventDefault()
					const targetUser = shown[clampedIdx]
					const typed = query.trim().replace(/^@/, '')
					if (targetUser !== undefined) add(targetUser)
					// Without suggestions the handle stands for the person; the server checks it.
					else if (options === null && typed !== '') {
						add({ id: typed, handle: typed, displayName: `@${typed}` })
					}
				}}
				className="border-line bg-page text-ink-strong placeholder:text-ink-weak/60 hover:border-ink-weak focus:border-accent h-control w-full rounded-[2px] border px-2.5 text-ui outline-none disabled:opacity-60"
			/>
			{typedNow !== '' && shown.length > 0 ? (
				<ul
					id="people-picker-list"
					role="listbox"
					className="border-line divide-line-soft max-h-52 divide-y overflow-y-auto rounded-[2px] border"
				>
					{shown.map((user, index) => {
						const isActive = index === clampedIdx
						return (
							<li
								key={user.id}
								id={`people-picker-option-${index}`}
								role="option"
								aria-selected={isActive}
								onMouseMove={() => setActiveIdx(index)}
								onClick={() => add(user)}
								className={`flex w-full cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left ${
									isActive ? 'bg-selected' : 'hover:bg-hover'
								}`}
							>
								<UserAvatar user={user} size="sm" />
								<span className="text-ink-strong truncate">{user.displayName}</span>
								<span className="text-ink-weak truncate font-mono text-meta">@{user.handle}</span>
							</li>
						)
					})}
				</ul>
			) : (
				typedNow !== '' &&
				(isLoadingSuggestions ? (
					<p className="text-ink-weak text-meta">{t`正在查找成员…`}</p>
				) : options !== null ? (
					<p className="text-ink-weak text-meta">{t`未找到匹配成员`}</p>
				) : (
					<p className="text-ink-weak text-meta">{t`按 Enter 添加 @${typedNow}`}</p>
				))
			)}
		</div>
	)
}
