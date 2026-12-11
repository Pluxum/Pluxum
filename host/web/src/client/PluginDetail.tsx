import { Badge, Button, Divider, Group, Stack, Switch, Text, Title } from '@mantine/core'
import type {
	PluginControlBatchResult,
	PluginLifecycleCommand,
	PluginStatusSnapshot,
	RuntimeManagementClient,
} from '@pluxel/services/management/client'
import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { ConfigEditor } from './ConfigEditor'

export function PluginDetail({
	client,
	plugin,
	managedRevision,
	readonly,
}: {
	client: RuntimeManagementClient
	plugin: PluginStatusSnapshot
	managedRevision: string
	readonly: boolean
}) {
	const queryClient = useQueryClient()
	const [pending, setPending] = useState<string>()
	const [error, setError] = useState<string>()
	const [unknown, setUnknown] = useState(false)
	const running = plugin.lifecycleState === 'running'

	const run = async (key: string, request: () => Promise<PluginControlBatchResult>) => {
		setPending(key)
		setError(undefined)
		setUnknown(false)
		try {
			setError(batchError(await request()))
		} catch {
			// The connection went away mid-call (a restart can invalidate the session itself), so the
			// outcome is unknown: the refreshed status below is what counts, not a retry.
			setUnknown(true)
		} finally {
			setPending(undefined)
			await queryClient.invalidateQueries({ queryKey: ['catalog'] })
		}
	}
	const lifecycle = (command: PluginLifecycleCommand) =>
		run(command, () =>
			client.plugins.applyLifecycleCommands([{ address: plugin.address, command }]),
		)

	return (
		<Stack gap="lg">
			<Stack gap={4}>
				<Group gap="xs" align="baseline">
					<Title order={3}>{plugin.label.title}</Title>
					{plugin.label.qualifier ? <Text c="dimmed">{plugin.label.qualifier}</Text> : null}
				</Group>
				<Text size="xs" c="dimmed" ff="monospace">
					{plugin.reference}
				</Text>
			</Stack>

			<Group gap="sm">
				<Badge variant="light" color={running ? 'teal' : 'gray'}>
					{running ? '运行中' : '已停止'}
				</Badge>
				{running ? (
					<>
						<Button
							size="xs"
							variant="default"
							loading={pending === 'stop'}
							disabled={pending !== undefined}
							onClick={() => void lifecycle('stop')}
						>
							停止
						</Button>
						<Button
							size="xs"
							variant="default"
							loading={pending === 'restart'}
							disabled={pending !== undefined}
							onClick={() => void lifecycle('restart')}
						>
							重启
						</Button>
					</>
				) : (
					<Button
						size="xs"
						loading={pending === 'start'}
						disabled={pending !== undefined || plugin.availability === 'unavailable'}
						onClick={() => void lifecycle('start')}
					>
						启动
					</Button>
				)}
				<Switch
					ml="auto"
					label="自动启动"
					checked={plugin.autoStart}
					disabled={readonly || pending !== undefined}
					onChange={(event) => {
						const autoStart = event.currentTarget.checked
						void run('autoStart', () =>
							client.plugins.setAutoStart([{ address: plugin.address, autoStart }], {
								expectedManagedRevision: managedRevision,
							}),
						)
					}}
				/>
			</Group>

			{error ? <Text c="red">{error}</Text> : null}
			{unknown ? <Text c="dimmed">未收到回执，以当前状态为准</Text> : null}
			{plugin.issues.map((issue) => (
				<Text key={issue.id} c="red" size="sm">
					{issue.message}
				</Text>
			))}

			<Divider />
			<ConfigEditor client={client} address={plugin.address} route={plugin.route} />
		</Stack>
	)
}

function batchError(result: PluginControlBatchResult): string | undefined {
	if (result.ok) return undefined
	if ('error' in result) return result.error
	const failed = result.results.find((item) => !item.ok)
	return failed && !failed.ok ? failed.error : '操作未完成'
}
