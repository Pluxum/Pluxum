// A module's status light.

import { useLingui } from '@lingui/react/macro'

import type { ModuleHealth, ModuleProblem } from '../../lib/admin-modules'

const TONE: Readonly<Record<ModuleHealth, string>> = {
	running: 'bg-success',
	attention: 'bg-warning',
	error: 'bg-danger',
	off: 'bg-ink-faint/40',
}

/** The words behind the light, for the tooltip and screen readers. */
export function useStatusText() {
	const { t } = useLingui()
	return (health: ModuleHealth, problem?: ModuleProblem): string => {
		if (problem === 'failed') return t`启动失败`
		if (problem === 'quarantined') return t`已隔离`
		if (problem === 'missing-deps') return t`缺依赖`
		if (problem === 'not-started') return t`未启动`
		if (problem === 'no-smtp') return t`未配置 SMTP，发不出邮件`
		if (problem === 'no-api-key') return t`未填 API Key，翻译不可用`
		return health === 'off' ? t`已关` : t`运行中`
	}
}

export function StatusDot({
	health,
	problem,
	className = '',
}: {
	health: ModuleHealth
	problem?: ModuleProblem
	className?: string
}) {
	const text = useStatusText()(health, problem)
	return (
		<span
			title={text}
			data-health={health}
			className={`inline-block size-2 shrink-0 rounded-full ${TONE[health]} ${className}`}
		>
			<span className="sr-only">{text}</span>
		</span>
	)
}
