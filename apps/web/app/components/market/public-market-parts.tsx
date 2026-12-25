// Reusable UI pieces for the public read-only plugin directory (`/market` & `/market/p/:id`).
import { Trans, useLingui } from '@lingui/react/macro'
import { IconButton, Panel } from '@pluxum/ui'
import { Check, Copy } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'

export const REGISTRY_REPO_URL = 'https://github.com/Pluxum/registry'

export function GithubMark() {
	return (
		<svg aria-hidden width={13} height={13} viewBox="0 0 24 24" fill="currentColor">
			<path d="M12 .5C5.65.5.5 5.65.5 12a11.5 11.5 0 0 0 7.86 10.92c.58.1.79-.25.79-.56v-2c-3.2.7-3.87-1.37-3.87-1.37-.52-1.33-1.28-1.69-1.28-1.69-1.04-.71.08-.7.08-.7 1.15.08 1.76 1.19 1.76 1.19 1.03 1.76 2.69 1.25 3.35.96.1-.75.4-1.25.73-1.54-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.42-2.7 5.4-5.26 5.68.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
		</svg>
	)
}

export function NpmMark() {
	return (
		<svg aria-hidden width={13} height={13} viewBox="0 0 24 24" fill="currentColor">
			<path d="M1.763 0C.786 0 0 .786 0 1.763v20.474C0 23.214.786 24 1.763 24h20.474c.977 0 1.763-.786 1.763-1.763V1.763C24 .786 23.214 0 22.237 0zM5.13 5.323l13.837.019-.009 13.836h-3.464l.01-10.382h-3.456L12.04 19.17H5.113z" />
		</svg>
	)
}

/** A name and its value side by side. With `href` the value takes the accent and the badge is a link. */
export function RegistryBadge({
	icon,
	label,
	href,
	children,
}: {
	icon: ReactNode
	label: ReactNode
	href?: string
	children: ReactNode
}) {
	const box = 'inline-flex h-6 max-w-full items-stretch overflow-hidden rounded-[2px] text-meta'
	const name = (
		<span className="bg-control text-ink-strong flex shrink-0 items-center gap-1.5 px-2">
			{icon}
			{label}
		</span>
	)
	if (href === undefined) {
		return (
			<span className={box}>
				{name}
				<span className="bg-panel text-ink flex min-w-0 items-center px-2">
					<span className="truncate">{children}</span>
				</span>
			</span>
		)
	}
	return (
		<a href={href} target="_blank" rel="noreferrer nofollow" className={`group ${box}`}>
			{name}
			<span className="bg-accent-soft flex min-w-0 items-center px-2 text-[color-mix(in_srgb,var(--c-accent)_65%,var(--c-text-strong))]">
				<span className="truncate underline-offset-2 group-hover:underline">{children}</span>
			</span>
		</a>
	)
}

type CopyState = 'copied' | 'refused' | null

function useCopy(text: string) {
	const [result, setResult] = useState<CopyState>(null)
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
			setResult('refused')
		}
	}
	return { result, copy }
}

/** The icon alone, for a catalogue row where every plugin has one. */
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

/** A package name on a bar whose right end copies it. */
export function CopyBar({ name }: { name: string }) {
	const { result, copy } = useCopy(name)
	return (
		<div>
			<Panel className="flex min-h-11 items-stretch overflow-hidden">
				<code className="text-ink-strong min-w-0 flex-1 self-center px-4 py-2 font-mono break-all select-all">
					{name}
				</code>
				<button
					type="button"
					onClick={() => void copy()}
					className="text-ink-weak hover:bg-hover hover:text-ink-strong active:bg-pressed flex shrink-0 cursor-pointer items-center gap-2 px-4 text-meta -outline-offset-2 transition-colors"
				>
					{result === 'copied' ? (
						<Check aria-hidden size={14} className="text-success" />
					) : (
						<Copy aria-hidden size={14} />
					)}
					<span className="grid text-left max-sm:sr-only">
						<span className={`col-start-1 row-start-1 ${result === 'copied' ? 'invisible' : ''}`}>
							<Trans>复制包名</Trans>
						</span>
						{result === 'copied' && (
							<span aria-hidden className="col-start-1 row-start-1">
								<Trans>已复制</Trans>
							</span>
						)}
					</span>
				</button>
			</Panel>
			<p role="status" className={result === 'refused' ? 'mt-1.5 text-meta' : 'sr-only'}>
				{result === 'copied' && <Trans>已复制</Trans>}
				{result === 'refused' && <Trans>复制失败，请手动复制</Trans>}
			</p>
		</div>
	)
}
