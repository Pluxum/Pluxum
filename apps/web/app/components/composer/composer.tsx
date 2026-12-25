import type { PreviewDto } from '@pluxum/domain'
import { TextArea, TextField } from '@heroui/react'
import { Code, Type } from 'lucide-react'
import type { Extensions } from '@tiptap/core'
import { useHotkey } from '@tanstack/react-hotkeys'
import { useEffect, useId, useRef, useState } from 'react'
import { useRouteLoaderData } from 'react-router'
import { useLingui } from '@lingui/react/macro'

import { storeDraft, useDraft } from '../../lib/drafts'
import type { loader as rootLoader } from '../../root'
import {
	ComposerToolbarSlots,
	useComposerEditorExtensions,
	type InsertAttachment,
} from '../../slots/slots'
import { Button, ConfirmDialog, FormError, Notice } from '@pluxum/ui'

type RichModule = typeof import('./rich-editor')

type Mode = 'source' | 'rich'

// Remembers a visitor who prefers writing Markdown by hand.
const MODE_KEY = 'forum_composer_mode'

function preferredMode(): Mode | null {
	try {
		const stored = window.localStorage.getItem(MODE_KEY)
		return stored === 'source' || stored === 'rich' ? stored : null
	} catch {
		return null
	}
}

function rememberMode(mode: Mode): void {
	try {
		window.localStorage.setItem(MODE_KEY, mode)
	} catch {
		// Storage can be unavailable (private windows); the choice then lasts for this box only.
	}
}

// The editor module once it has been loaded, so that boxes mounted later (the next reply, an
// edit) can start in rich mode at once instead of showing the textarea for a moment first.
let loadedRich: RichModule | null = null

/** Pure check for whether a composer box should start directly in rich mode on mount. */
function shouldStartRich({
	format,
	hasRichModule,
	sourcePreferred,
	deferRich,
}: {
	format: string
	hasRichModule: boolean
	sourcePreferred: boolean
	deferRich: boolean
}): boolean {
	return !deferRich && hasRichModule && format === 'markdown' && !sourcePreferred
}

/** Normalizes outer blank lines and CRLF that `markdownOf()` strips without changing rendered HTML. */
function normalizeMarkdownEdges(source: string): string {
	return source.replaceAll('\r\n', '\n').replace(/^\n+/, '').trimEnd()
}

/** The mode a box can start in without waiting. Before the editor is loaded (or when deferred) that is the source. */
function initialMode(format: string, source: string, deferRich: boolean): Mode {
	const currentRich = loadedRich
	if (
		currentRich === null ||
		!shouldStartRich({
			format,
			hasRichModule: true,
			sourcePreferred: preferredMode() === 'source',
			deferRich,
		})
	) {
		return 'source'
	}
	if (source.trim() === '') return 'rich'
	try {
		return normalizeMarkdownEdges(currentRich.roundTrip(source)) === normalizeMarkdownEdges(source)
			? 'rich'
			: 'source'
	} catch {
		return 'source'
	}
}

/** Whether the rich editor writes `source` back unchanged (ignoring leading/trailing blank lines). */
function keepsSource(rich: RichModule, extra: Extensions, source: string): boolean {
	try {
		return normalizeMarkdownEdges(rich.roundTrip(source, extra)) === normalizeMarkdownEdges(source)
	} catch {
		return false
	}
}

/** The forum's rendering of a body that is not saved yet, or null when it cannot be had. */
async function renderedHtmlOf(body: string, signal: AbortSignal): Promise<string | null> {
	try {
		const response = await fetch('/api/forum/preview', {
			method: 'POST',
			headers: { 'content-type': 'application/json', accept: 'application/json' },
			body: JSON.stringify({ body }),
			signal,
		})
		if (!response.ok) return null
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- forum-api validates this response against the schema PreviewDto mirrors.
		const preview = (await response.json()) as PreviewDto
		return preview.bodyHtml
	} catch {
		return null
	}
}

/**
 * Whether the rich editor can take over this source without changing how the post looks. The
 * editor rewrites Markdown in its own style, which is fine while the rendered HTML stays the
 * same; syntax it does not know (tables, images, raw HTML) would be lost, and such a post is
 * better edited as source.
 */
async function fitsRichEditor(
	rich: RichModule,
	extra: Extensions,
	source: string,
	renderedHtml: string | undefined,
	signal: AbortSignal,
): Promise<boolean> {
	if (source.trim() === '') return true
	let rewritten: string
	try {
		rewritten = rich.roundTrip(source, extra)
	} catch {
		return false
	}
	if (normalizeMarkdownEdges(rewritten) === normalizeMarkdownEdges(source)) return true
	if (renderedHtml === undefined) return false
	return (await renderedHtmlOf(rewritten, signal)) === renderedHtml
}

/**
 * The text box for a post body. The server renders a plain textarea, so posting works without
 * JavaScript. In the browser, while posts are rendered as Markdown, a rich-text editor is loaded
 * on demand and takes the textarea's place; it writes Markdown into the same form field. The
 * visitor can switch between the editor and the Markdown source at any time.
 */
export function Composer({
	name = 'body',
	label,
	hideLabel = false,
	required,
	maxLength,
	defaultValue = '',
	renderedHtml,
	rows = 6,
	placeholder,
	autoFocus = false,
	deferRich = false,
	insertRef,
	fill = false,
	framed = false,
	footerEnd,
	draftKey,
	draftBase,
	opening = false,
	openingKind,
	busy = false,
	onValueChange,
}: {
	name?: string
	label: string
	hideLabel?: boolean
	required?: boolean
	maxLength?: number
	/** The saved source when editing an existing post. */
	defaultValue?: string
	/** How the forum renders `defaultValue`, to tell whether the rich editor would change it. */
	renderedHtml?: string
	rows?: number
	placeholder?: string
	autoFocus?: boolean
	/** Defer Tiptap instantiation to idle / focus so rapid route switches stay instant. */
	deferRich?: boolean
	/** Receives the box's insert function, so something outside it (a drop) can put a link in. */
	insertRef?: React.RefObject<InsertAttachment | null>
	/** Grow the writing area into the height of a flex column around it (the dock). */
	fill?: boolean
	/** Single flat hairline-bordered frame with tools and actions tucked into its footer bar. */
	framed?: boolean
	/** Controls rendered at the right end of the footer bar when `framed` is true (e.g. submit). */
	footerEnd?: React.ReactNode
	/** Keeps the text as a draft under this key (Pluxum Drafts), restored when the box opens again. */
	draftKey?: string
	/**
	 * The version of an existing post being edited. A draft of another version is offered instead of
	 * put in, and one that was put in says so.
	 */
	draftBase?: string
	/** The box writes a thread's opening post (a new topic or note), which extensions may add to. */
	opening?: boolean
	/** Distinguishes full topics from quick notes when `opening` is true. */
	openingKind?: 'topic' | 'note'
	/** Ignores duplicate submit shortcuts while the enclosing form is submitting. */
	busy?: boolean
	/** Notifies parent controls when the text value changes (used for dirty guards). */
	onValueChange?: (value: string) => void
}) {
	const { t } = useLingui()
	const fieldId = useId()
	const format = useRouteLoaderData<typeof rootLoader>('root')?.meta?.content.format ?? 'plain'
	const [value, setValue] = useState(defaultValue)
	const [validationError, setValidationError] = useState<string | undefined>(undefined)
	const [confirmRichSwitch, setConfirmRichSwitch] = useState(false)
	// On the first page load (or when deferred) nothing is mounted as rich yet.
	const [mode, setMode] = useState<Mode>(() => initialMode(format, defaultValue, deferRich))
	const [rich, setRich] = useState<RichModule | null>(loadedRich)
	const editorExtensions = useComposerEditorExtensions()
	// What running extensions add to the editor, once loaded together with it.
	const [extra, setExtra] = useState<Readonly<{ key: string; extensions: Extensions }> | null>(null)
	// False once the rich editor is known to change how the saved source renders.
	const [fits, setFits] = useState(true)
	const [focusOnUpgrade, setFocusOnUpgrade] = useState(false)
	const root = useRef<HTMLDivElement>(null)
	const triggerUpgradeRef = useRef<(() => void) | null>(null)
	const latest = useRef(value)
	const lastNotified = useRef(value)
	const onValueChangeRef = useRef(onValueChange)
	useEffect(() => {
		onValueChangeRef.current = onValueChange
	}, [onValueChange])
	useEffect(() => {
		latest.current = value
		if (lastNotified.current === value) return
		lastNotified.current = value
		onValueChangeRef.current?.(value)
	}, [value])
	// A restored draft replaces the text; the rich editor takes text only when it mounts.
	const [restoreCount, setRestoreCount] = useState(0)
	const restored = useRef<string | null>(null)
	// What became of an edit's draft: put in the box, or offered because the post changed since.
	const [draftNotice, setDraftNotice] = useState<
		Readonly<{ kind: 'restored'; base: string }> | Readonly<{ kind: 'stale'; body: string }> | null
	>(null)
	const editorState = useRef({ rich, extra })
	useEffect(() => {
		editorState.current = { rich, extra }
	}, [rich, extra])
	const busyRef = useRef(busy)
	const submitLockRef = useRef(false)
	useEffect(() => {
		busyRef.current = busy
		if (!busy) submitLockRef.current = false
	}, [busy])
	const putIn = (body: string) => {
		latest.current = body
		restored.current = body
		setValue(body)
		setRestoreCount((count) => count + 1)
		const shown = editorState.current
		if (
			shown.rich !== null &&
			shown.extra !== null &&
			!keepsSource(shown.rich, shown.extra.extensions, body)
		) {
			setMode('source')
		}
	}
	const reset = () => {
		latest.current = defaultValue
		restored.current = null
		setValue(defaultValue)
		setRestoreCount((count) => count + 1)
		setDraftNotice(null)
	}
	useDraft({
		key: draftKey,
		value,
		pristine: () => latest.current === defaultValue,
		restore: (body) => {
			if (body === defaultValue) return
			putIn(body)
			if (draftBase !== undefined) setDraftNotice({ kind: 'restored', base: draftBase })
		},
		base: draftBase,
		onStale: (body) => {
			if (body !== defaultValue) setDraftNotice({ kind: 'stale', body })
		},
		onCleared: reset,
		formOf: () => root.current,
	})
	// After a refused save the box no longer opened with the post's current version.
	const shownNotice =
		draftNotice?.kind === 'restored' && draftNotice.base !== draftBase ? null : draftNotice
	const draftNoticeBar = shownNotice !== null && (
		<Notice tone="info">
			<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
				<span className="min-w-0 flex-1 basis-48">
					{shownNotice.kind === 'restored'
						? t`已恢复上次没保存的修改`
						: t`有一份没保存的修改，但帖子在那之后又被改过，所以没有自动填入`}
				</span>
				{shownNotice.kind === 'restored' ? (
					<Button size="sm" tone="ghost" type="button" onPress={reset}>
						{t`用当前版本`}
					</Button>
				) : (
					<>
						<Button
							size="sm"
							tone="ghost"
							type="button"
							onPress={() => {
								putIn(shownNotice.body)
								setDraftNotice(null)
							}}
						>
							{t`填入那份修改`}
						</Button>
						<Button
							size="sm"
							tone="ghost"
							type="button"
							onPress={() => {
								// Once something is typed, that is what the draft holds.
								if (draftKey !== undefined && latest.current === defaultValue) {
									void storeDraft(draftKey, '')
								}
								setDraftNotice(null)
							}}
						>
							{t`丢弃`}
						</Button>
					</>
				)}
			</div>
		</Notice>
	)

	useEffect(() => {
		// Formatting exists only while posts are rendered as Markdown.
		if (format !== 'markdown') return undefined
		const abort = new AbortController()
		let started = false
		let cancelIdle: (() => void) | null = null

		const runUpgrade = () => {
			if (started || abort.signal.aborted) return
			started = true
			cancelIdle?.()
			cancelIdle = null
			void (async () => {
				let loaded: RichModule
				let extensions: Extensions
				try {
					;[loaded, extensions] = await Promise.all([
						loadedRich ?? import('./rich-editor'),
						editorExtensions.load(),
					])
				} catch {
					// Without the editor the textarea simply stays.
					return
				}
				loadedRich = loaded
				if (abort.signal.aborted) return
				setExtra({ key: editorExtensions.key, extensions })
				setRich(loaded)
				const suits = await fitsRichEditor(
					loaded,
					extensions,
					defaultValue,
					renderedHtml,
					abort.signal,
				)
				if (abort.signal.aborted) return
				setFits(suits)
				// Take over only a box the visitor has not started typing in (a restored draft counts as
				// untouched when the editor keeps it as it is).
				const current = latest.current
				const untouched =
					current === defaultValue
						? suits
						: current === restored.current && keepsSource(loaded, extensions, current)
				if (untouched && preferredMode() !== 'source') setMode('rich')
			})()
		}

		triggerUpgradeRef.current = runUpgrade

		if (!deferRich) {
			runUpgrade()
		} else if (typeof window.requestIdleCallback === 'function') {
			const handle = window.requestIdleCallback(() => runUpgrade())
			cancelIdle = () => window.cancelIdleCallback(handle)
		} else {
			const handle = window.setTimeout(runUpgrade, 80)
			cancelIdle = () => window.clearTimeout(handle)
		}

		return () => {
			triggerUpgradeRef.current = null
			cancelIdle?.()
			abort.abort()
		}
	}, [format, defaultValue, renderedHtml, deferRich, editorExtensions])

	function choose(next: Mode) {
		rememberMode(next)
		setMode(next)
	}

	function submit() {
		if (busyRef.current || submitLockRef.current) return
		const form = root.current?.closest('form')
		if (!form) return
		submitLockRef.current = true
		form.requestSubmit()
	}
	// Release the synchronous submit lock if validation stopped submission before navigation began.
	useEffect(() => {
		const form = root.current?.closest('form')
		if (!form) return undefined
		const onSubmit = (event: Event) => {
			if (busyRef.current) {
				event.preventDefault()
				event.stopPropagation()
				return
			}
			// Reset after a tick when no navigation/fetcher takes over via `busy`.
			window.setTimeout(() => {
				if (!busyRef.current) submitLockRef.current = false
			}, 400)
		}
		form.addEventListener('submit', onSubmit)
		return () => form.removeEventListener('submit', onSubmit)
	}, [])
	// Ctrl/⌘+Enter sends from the Markdown box; the rich editor binds it in its own keymap, ahead
	// of its hard break, and its handling marks the key as done, so this does not send twice.
	useHotkey('Mod+Enter', submit, { target: root })

	const showRich = mode === 'rich' && rich !== null && extra !== null && format === 'markdown'

	useEffect(() => {
		const form = root.current?.closest('form')
		if (!form || !showRich) return undefined
		const onSubmit = (event: Event) => {
			const current = latest.current
			if (required && current.trim() === '') {
				event.preventDefault()
				event.stopPropagation()
				setValidationError(t`请填写内容`)
				return
			}
			if (maxLength !== undefined && current.length > maxLength) {
				event.preventDefault()
				event.stopPropagation()
				setValidationError(t`内容不能超过 ${maxLength} 个字符`)
				return
			}
			setValidationError(undefined)
		}
		form.addEventListener('submit', onSubmit, true)
		return () => form.removeEventListener('submit', onSubmit, true)
	}, [showRich, required, maxLength, t])

	// Set by the rich editor while it is shown.
	const richInsert = useRef<InsertAttachment | null>(null)

	/** Puts an uploaded file where the visitor is writing; extension toolbar buttons call this. */
	const insert: InsertAttachment = (item) => {
		if (showRich && richInsert.current !== null) {
			richInsert.current(item)
			return
		}
		const shown = item.text.replaceAll(/[[\]\\]/g, '\\$&')
		const markdown = `${item.kind === 'image' ? '!' : ''}[${shown}](${item.href})`
		const area = root.current?.querySelector('textarea')
		const current = latest.current
		const start = area?.selectionStart ?? current.length
		const end = area?.selectionEnd ?? current.length
		const before = current.slice(0, start)
		const spaced = before === '' || /\s$/.test(before) ? markdown : ` ${markdown}`
		const next = `${before}${spaced} ${current.slice(end)}`
		latest.current = next
		setValue(next)
		const caret = before.length + spaced.length + 1
		requestAnimationFrame(() => {
			area?.focus()
			area?.setSelectionRange(caret, caret)
		})
	}

	useEffect(() => {
		if (insertRef) insertRef.current = insert
		return () => {
			if (insertRef) insertRef.current = null
		}
	})

	const tools = (
		<ComposerToolbarSlots
			insert={insert}
			opening={opening}
			openingKind={opening ? (openingKind ?? 'topic') : undefined}
		/>
	)

	const overLimit = maxLength !== undefined && value.length > maxLength
	const showCount = maxLength !== undefined && value.length > maxLength * 0.8
	const hint =
		format !== 'markdown' || showRich
			? undefined
			: fits
				? t`支持 Markdown`
				: t`含复杂语法，已保持源码模式`

	const toggle = rich !== null && format === 'markdown' && (
		<button
			type="button"
			className={`button button--ghost button--sm text-ink-weak${framed ? '' : ' ml-auto'}`}
			onClick={() => {
				if (!showRich) {
					const current = latest.current
					const safe =
						current.trim() === '' ||
						(extra !== null && keepsSource(rich, extra.extensions, current))
					if (!safe) {
						setConfirmRichSwitch(true)
						return
					}
				}
				choose(showRich ? 'source' : 'rich')
			}}
		>
			{showRich ? <Code aria-hidden /> : <Type aria-hidden />}
			{showRich ? t`Markdown 源码` : t`富文本`}
		</button>
	)

	const upgradingToRich = !showRich && rich === null && format === 'markdown' && !deferRich

	const editorBody = showRich ? (
		<>
			<input type="hidden" name={name} value={value} />
			<rich.RichEditor
				// A different set of extensions needs a new editor; it starts from the text so far.
				key={`${extra.key}:${restoreCount}`}
				extensions={extra.extensions}
				initial={value}
				label={label}
				placeholder={placeholder}
				rows={rows}
				autoFocus={autoFocus || focusOnUpgrade}
				onChange={(next) => {
					latest.current = next
					setValue(next)
					if (validationError !== undefined) setValidationError(undefined)
				}}
				onSubmit={submit}
				insertRef={richInsert}
			/>
		</>
	) : (
		<div className={upgradingToRich ? 'composer' : undefined}>
			{upgradingToRich && <div aria-hidden className="composer-toolbar h-9" />}
			<TextField
				name={name}
				isRequired={required}
				maxLength={maxLength}
				value={value}
				aria-label={label}
				onChange={(next) => {
					latest.current = next
					setValue(next)
					if (validationError !== undefined) setValidationError(undefined)
				}}
				fullWidth
			>
				<TextArea
					id={fieldId}
					rows={rows}
					placeholder={placeholder}
					autoFocus={autoFocus}
					className={format === 'markdown' ? 'font-mono' : undefined}
					onFocus={() => {
						if (
							deferRich &&
							mode === 'source' &&
							format === 'markdown' &&
							preferredMode() !== 'source'
						) {
							setFocusOnUpgrade(true)
							triggerUpgradeRef.current?.()
						}
					}}
					onBlur={() => {
						setFocusOnUpgrade(false)
					}}
				/>
			</TextField>
		</div>
	)

	const countIndicator = showCount && (
		<span className={`tabular-nums ${overLimit ? 'text-danger font-bold' : ''}`} aria-live="polite">
			{value.length} / {maxLength}
		</span>
	)

	if (framed) {
		return (
			<div ref={root} className={`flex flex-col gap-1.5${fill ? ' composer-fill' : ''}`}>
				{!hideLabel &&
					(showRich ? (
						<span className="label">{label}</span>
					) : (
						<label htmlFor={fieldId} className="label">
							{label}
						</label>
					))}
				{validationError !== undefined && <FormError message={validationError} />}
				{draftNoticeBar}
				<div className="composer-frame">
					{editorBody}
					<div className="border-line-soft bg-sunken/35 flex flex-wrap items-center justify-between gap-2 border-t px-2.5 py-2">
						<div className="flex flex-wrap items-center gap-1.5">
							<div className="flex flex-wrap items-center gap-1 empty:hidden">{tools}</div>
							{toggle}
							{(hint !== undefined || showCount) && (
								<div className="text-ink-faint flex items-center gap-2 pl-1.5 text-meta">
									{hint !== undefined && <span>{hint}</span>}
									{countIndicator}
								</div>
							)}
						</div>
						{footerEnd !== undefined && (
							<div className="ml-auto flex shrink-0 items-center gap-2.5">{footerEnd}</div>
						)}
					</div>
				</div>
				<ConfirmDialog
					isOpen={confirmRichSwitch}
					onOpenChange={setConfirmRichSwitch}
					title={t`切换到富文本模式？`}
					body={t`当前内容包含复杂 Markdown 或原始 HTML，切换后可能丢失部分格式。建议先复制备份后再切换。`}
					confirmLabel={t`仍要切换`}
					confirmTone="primary"
					onConfirm={() => choose('rich')}
				/>
			</div>
		)
	}

	return (
		<div ref={root} className={`flex flex-col gap-1${fill ? ' composer-fill' : ''}`}>
			<div className="flex min-h-7 flex-wrap items-center justify-between gap-x-2 gap-y-1 empty:hidden">
				<div className="flex flex-wrap items-center gap-x-2 gap-y-1 empty:hidden">
					{!hideLabel &&
						(showRich ? (
							<span className="label">{label}</span>
						) : (
							<label htmlFor={fieldId} className="label">
								{label}
							</label>
						))}
					<div className="flex flex-wrap items-center gap-1.5 empty:hidden">{tools}</div>
				</div>
				{toggle}
			</div>
			{validationError !== undefined && <FormError message={validationError} />}
			{draftNoticeBar}
			{editorBody}
			{(hint !== undefined || showCount) && (
				<div className="text-ink-weak flex items-start justify-between gap-3 text-meta">
					<span>{hint}</span>
					{countIndicator}
				</div>
			)}
			<ConfirmDialog
				isOpen={confirmRichSwitch}
				onOpenChange={setConfirmRichSwitch}
				title={t`切换到富文本模式？`}
				body={t`当前内容包含复杂 Markdown 或原始 HTML，切换后可能丢失部分格式。建议先复制备份后再切换。`}
				confirmLabel={t`仍要切换`}
				confirmTone="primary"
				onConfirm={() => choose('rich')}
			/>
		</div>
	)
}
