// Every module in one list: what a phone opens, where wider screens have them in the sidebar.

import { Trans } from '@lingui/react/macro'
import { useEffect, useState } from 'react'
import { redirect, useOutletContext } from 'react-router'

import type { Route } from './+types/admin-plugins'
import type { AdminOutlet } from './admin'
import { ModuleNav } from '../components/admin/module-nav'
import { StageLink } from '../components/stage/stage'
import { Button, ButtonLink, Notice } from '@pluxum/ui'
import { modulePath } from '../lib/admin-modules'
import { takeReloadNotice } from '../lib/reload-notice'

export function loader({ request }: Route.LoaderArgs) {
	const url = new URL(request.url)
	// Links of the form `?plugin=x` go to that module's page.
	const wanted = url.searchParams.get('plugin')
	if (wanted !== null && wanted !== '') {
		url.searchParams.delete('plugin')
		// The rest goes along: a sign-in redirect says how it went in the query.
		throw redirect(`${modulePath(wanted)}${url.search}`)
	}
	return { status: url.searchParams.get('status') }
}

export default function AdminPluginsRoute({ loaderData }: Route.ComponentProps) {
	const { status } = loaderData
	const { entries, layout, saveLayout, installAvailable, installsFromMarket } =
		useOutletContext<AdminOutlet>()
	const [notice, setNotice] = useState<string>()
	const [arranging, setArranging] = useState(false)

	useEffect(() => {
		const stored = takeReloadNotice()
		// oxlint-disable-next-line react/set-state-in-effect -- session storage is only there after hydration; runs once.
		if (stored?.pluginId === null) setNotice(stored.message)
	}, [])

	const filtered = status === null ? entries : entries.filter((entry) => entry.status === status)
	// A filtered list leaves out the groups with nothing in them, so it is not for arranging.
	const shown =
		status === null
			? layout
			: {
					groups: layout.groups.filter((group) =>
						group.modules.some((id) => filtered.some((entry) => entry.id === id)),
					),
				}

	return (
		<div className="flex max-w-xl flex-col gap-4">
			{notice !== undefined && <Notice tone="success">{notice}</Notice>}
			<div className="flex flex-wrap gap-2">
				{installAvailable && (
					<>
						{installsFromMarket && (
							<ButtonLink to="/admin/market" size="sm" tone="primary">
								<Trans>模块目录</Trans>
							</ButtonLink>
						)}
						<ButtonLink to="/admin/plugins/install" size="sm">
							<Trans>按包名安装</Trans>
						</ButtonLink>
					</>
				)}
				{status === null && (
					<div className="ml-auto">
						<Button type="button" size="sm" tone="ghost" onPress={() => setArranging(!arranging)}>
							{arranging ? <Trans>完成</Trans> : <Trans>整理分组</Trans>}
						</Button>
					</div>
				)}
			</div>
			{status !== null && (
				<p className="text-ink-weak flex items-center gap-2 text-meta">
					{filtered.length === 0 ? <Trans>没有匹配的模块</Trans> : <Trans>已筛选</Trans>}
					<StageLink to="/admin/plugins" className="text-ink-strong font-bold underline">
						<Trans>显示全部</Trans>
					</StageLink>
				</p>
			)}
			<ModuleNav
				list
				arranging={status === null && arranging}
				entries={filtered}
				layout={shown}
				onChange={saveLayout}
			/>
		</div>
	)
}
