import { Anchor, Text, TextInput } from '@mantine/core'
import type {
	PluginCatalogSnapshot,
	PluginStatusSnapshot,
	RuntimeManagementClient,
} from '@pluxel/services/management/client'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { PluginDetail } from './PluginDetail'

type Group = Readonly<{ id: string; name: string; plugins: readonly PluginStatusSnapshot[] }>

export function App({ client }: { client: RuntimeManagementClient }) {
	const catalog = useQuery({
		queryKey: ['catalog'],
		queryFn: () => client.catalog.snapshot(),
		refetchInterval: 5_000,
	})
	const [selected, select] = useSelectedRoute()
	const [filter, setFilter] = useState('')
	const groups = useMemo(
		() => (catalog.data ? groupPlugins(catalog.data, filter) : []),
		[catalog.data, filter],
	)

	// A failed refetch (e.g. across a reconnect) keeps the last snapshot on screen.
	if (!catalog.data) return catalog.error ? <Text c="red">{catalog.error.message}</Text> : null
	const { plugins, summary, statePolicy } = catalog.data
	const current = plugins.find((plugin) => plugin.route === selected)

	return (
		<div className="shell">
			<header className="topbar">
				<strong>Pluxum 管理</strong>
				<Text size="sm" c="dimmed">
					{summary.running} / {summary.total} 运行中
				</Text>
				<Anchor size="sm" href="/__pluxel/workbench" ml="auto">
					Workbench
				</Anchor>
			</header>
			<nav className="sidebar">
				<TextInput
					size="xs"
					placeholder="搜索插件"
					value={filter}
					onChange={(event) => setFilter(event.currentTarget.value)}
				/>
				{groups.map((group) => (
					<section key={group.id}>
						<Text size="xs" c="dimmed" className="group-name">
							{group.name}
						</Text>
						{group.plugins.map((plugin) => (
							<button
								type="button"
								key={plugin.route}
								className="plugin-row"
								aria-current={plugin.route === selected}
								onClick={() => select(plugin.route)}
							>
								<span className="dot" data-state={dotState(plugin)} />
								<span className="plugin-name">{plugin.label.text}</span>
							</button>
						))}
					</section>
				))}
			</nav>
			<main className="detail">
				{current ? (
					<PluginDetail
						key={current.route}
						client={client}
						plugin={current}
						managedRevision={statePolicy.managedRevision}
						readonly={statePolicy.readonly}
					/>
				) : (
					<Text c="dimmed">选择一个插件</Text>
				)}
			</main>
		</div>
	)
}

function groupPlugins(catalog: PluginCatalogSnapshot, filter: string): Group[] {
	const query = filter.trim().toLowerCase()
	const matches = (plugin: PluginStatusSnapshot) =>
		!query ||
		plugin.label.text.toLowerCase().includes(query) ||
		plugin.reference.toLowerCase().includes(query)
	const byKey = new Map(catalog.plugins.map((plugin) => [addressKey(plugin.address), plugin]))
	const placed = new Set<string>()
	const groups: Group[] = []
	for (const section of catalog.sections) {
		const plugins = section.nodes.flatMap((node) => {
			const key = addressKey(node)
			const plugin = byKey.get(key)
			if (!plugin) return []
			placed.add(key)
			return matches(plugin) ? [plugin] : []
		})
		if (plugins.length > 0) groups.push({ id: section.sectionId, name: section.name, plugins })
	}
	const rest = catalog.plugins.filter(
		(plugin) => !placed.has(addressKey(plugin.address)) && matches(plugin),
	)
	if (rest.length > 0) groups.push({ id: 'rest', name: '其他', plugins: rest })
	return groups
}

function addressKey(address: unknown): string {
	return JSON.stringify(address)
}

function dotState(plugin: PluginStatusSnapshot): 'issue' | 'running' | 'stopped' {
	if (plugin.issues.length > 0) return 'issue'
	return plugin.lifecycleState === 'running' ? 'running' : 'stopped'
}

/** The selected plugin lives in the hash, so a reload or a shared link reopens it. */
function useSelectedRoute(): [string | undefined, (route: string) => void] {
	const [route, setRoute] = useState(readHash)
	useEffect(() => {
		const sync = () => setRoute(readHash())
		window.addEventListener('hashchange', sync)
		return () => window.removeEventListener('hashchange', sync)
	}, [])
	return [
		route,
		(next) => {
			window.location.hash = encodeURIComponent(next)
		},
	]
}

function readHash(): string | undefined {
	return decodeURIComponent(window.location.hash.slice(1)) || undefined
}
