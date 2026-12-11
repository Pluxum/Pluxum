import '@mantine/core/styles.css'
import './styles.css'
import { Button, MantineProvider, Stack, Text } from '@mantine/core'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { session } from './session'

const queryClient = new QueryClient({
	defaultOptions: { queries: { retry: false, refetchOnWindowFocus: true } },
})
// A reconnect hands over a new client; read everything again through it.
session.subscribe((state) => {
	if (state.kind === 'ready') void queryClient.invalidateQueries()
})

function Gate() {
	const state = useSyncExternalStore(session.subscribe, session.get)
	if (state.kind === 'ready') return <App client={state.client} />
	if (state.kind === 'loading') return null
	return (
		<Stack className="gate" align="center" gap="sm">
			<Text>{state.kind === 'denied' ? '无权访问' : state.message}</Text>
			{state.kind === 'closed' ? (
				<Button size="xs" variant="default" onClick={() => window.location.reload()}>
					重新连接
				</Button>
			) : null}
		</Stack>
	)
}

const root = document.getElementById('root')
if (!root) throw new Error('Missing #root element')
const view = createRoot(root)
view.render(
	<StrictMode>
		<MantineProvider defaultColorScheme="auto">
			<QueryClientProvider client={queryClient}>
				<Gate />
			</QueryClientProvider>
		</MantineProvider>
	</StrictMode>,
)

if (import.meta.hot) {
	import.meta.hot.dispose(() => {
		view.unmount()
		session.dispose()
	})
}
