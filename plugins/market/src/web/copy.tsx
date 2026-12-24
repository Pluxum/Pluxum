import { Trans, useLingui } from '@lingui/react/macro'
import { Button, IconButton, type ButtonTone } from '@pluxum/ui'
import { Check, Copy } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'

type Result = 'copied' | 'refused' | null

function useCopy(text: string) {
	const [result, setResult] = useState<Result>(null)
	useEffect(() => {
		if (result === null) return undefined
		const timer = setTimeout(() => setResult(null), result === 'copied' ? 2000 : 6000)
		return () => clearTimeout(timer)
	}, [result])
	const copy = async () => {
		try {
			await navigator.clipboard.writeText(text)
			setResult('copied')
		} catch {
			// Refused by the browser, or not a secure connection.
			setResult('refused')
		}
	}
	return { result, copy }
}

/** Said aloud and shown; a refusal says what to do instead of leaving the press without effect. */
function CopyResult({ result }: { result: Result }) {
	return (
		<span role="status" className="text-ink-weak text-meta">
			{result === 'copied' && <Trans>已复制</Trans>}
			{result === 'refused' && <Trans>复制失败，请手动复制</Trans>}
		</span>
	)
}

export function CopyButton({
	text,
	tone = 'secondary',
	size = 'sm',
	children,
}: {
	text: string
	tone?: ButtonTone
	size?: 'sm' | 'md'
	children: ReactNode
}) {
	const { result, copy } = useCopy(text)
	return (
		<span className="inline-flex flex-wrap items-center gap-2">
			<Button type="button" tone={tone} size={size} onPress={() => void copy()}>
				{result === 'copied' ? <Check aria-hidden size={14} /> : <Copy aria-hidden size={14} />}
				{children}
			</Button>
			<CopyResult result={result} />
		</span>
	)
}

/** The icon alone, for a list where every row has one. */
export function CopyPackageIcon({ name }: { name: string }) {
	const { t } = useLingui()
	const { result, copy } = useCopy(name)
	return (
		<span className="relative z-10 inline-flex items-center">
			<IconButton size="sm" label={t`复制包名 ${name}`} onPress={() => void copy()}>
				{result === 'copied' ? (
					<Check aria-hidden className="text-success" />
				) : (
					<Copy aria-hidden />
				)}
			</IconButton>
			{/* The green check shows success; words would wrap the row and make the list jump. A
			refusal has no icon, so it is shown, out of the flow. */}
			<span
				role="status"
				aria-live="polite"
				className={
					result === 'refused'
						? 'bg-panel text-ink-weak absolute right-0 bottom-full px-1 text-meta whitespace-nowrap'
						: 'sr-only'
				}
			>
				{result === 'copied' && <Trans>已复制</Trans>}
				{result === 'refused' && <Trans>复制失败，请手动复制</Trans>}
			</span>
		</span>
	)
}

/** Text to take elsewhere, with its button. */
export function CopyBlock({ text, label }: { text: string; label: ReactNode }) {
	return (
		<div className="bg-panel rounded-[2px]">
			<div className="border-line-soft flex justify-end border-b px-2 py-1.5">
				<CopyButton text={text} tone="ghost">
					{label}
				</CopyButton>
			</div>
			<pre className="text-ink-strong overflow-x-auto p-4 font-mono text-meta select-text">
				{text}
			</pre>
		</div>
	)
}
