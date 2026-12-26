// What a module is and what hangs together with it, beside its settings.

import { Trans, useLingui } from '@lingui/react/macro'

import { Fact } from './plugin-facts'
import { StatusDot } from './status-dot'
import { StageLink } from '../stage/stage'
import { Panel } from '@pluxum/ui'
import { moduleHealth, moduleProblem, modulePath } from '../../lib/admin-modules'
import type { AdminPluginRecord } from '../../lib/admin-p4'

export function ModuleFacts({
	plugin,
	plugins,
	titleOf,
	className = '',
}: {
	plugin: AdminPluginRecord
	plugins: readonly AdminPluginRecord[]
	titleOf: (id: string) => string
	className?: string
}) {
	const { t } = useLingui()
	const health = moduleHealth(plugin)
	const problem = moduleProblem(plugin)
	// One word here; the reason is in the notice on the page and the light's tooltip.
	const word =
		health === 'running'
			? t`可用`
			: health === 'off'
				? t`已关闭`
				: problem === 'no-api-key'
					? t`部分可用`
					: t`不可用`
	const needs = (plugin.inject ?? []).flatMap(
		(service) => plugins.find((other) => other.provides === service) ?? [],
	)
	const needed = (plugin.dependents ?? []).flatMap(
		(id) => plugins.find((other) => other.id === id) ?? [],
	)

	const list = (modules: readonly AdminPluginRecord[]) => (
		<ul className="mt-0.5 space-y-0.5">
			{modules.map((module) => (
				<li key={module.id}>
					<StageLink
						to={modulePath(module.id)}
						className="hover:text-accent flex items-center gap-2"
					>
						<StatusDot health={moduleHealth(module)} problem={moduleProblem(module)} />
						<span className="truncate">{titleOf(module.id)}</span>
					</StageLink>
				</li>
			))}
		</ul>
	)

	return (
		<Panel className={`border-line-soft border px-4 py-4 ${className}`}>
			<dl className="grid grid-cols-2 gap-x-4 gap-y-4">
				<Fact label={<Trans>状态</Trans>}>
					<span className="flex items-center gap-2">
						<StatusDot health={health} problem={problem} />
						{word}
					</span>
				</Fact>
				<Fact label={<Trans>来源</Trans>}>
					{plugin.installed ? <Trans>第三方</Trans> : <Trans>内置</Trans>}
				</Fact>
				{plugin.version && (
					<Fact label={<Trans>版本</Trans>}>
						<span className="font-mono">v{plugin.version}</span>
					</Fact>
				)}
				{needs.length > 0 && (
					<div className="col-span-full">
						<Fact label={<Trans>依赖</Trans>}>{list(needs)}</Fact>
					</div>
				)}
				{needed.length > 0 && (
					<div className="col-span-full">
						<Fact label={<Trans>依赖它的模块</Trans>}>{list(needed)}</Fact>
					</div>
				)}
			</dl>
		</Panel>
	)
}
