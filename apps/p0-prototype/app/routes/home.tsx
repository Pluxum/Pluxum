import { copySetCookies } from '@pluxum/runtime/http'
import { PluginSlot } from '@pluxum/sdk/web'
import type { ReactNode } from 'react'
import { data, Form } from 'react-router'
import type { Route } from './+types/home'
import { pluxumServerContext } from '../server-context'

export async function loader({ request, context }: Route.LoaderArgs) {
	const srv = context.get(pluxumServerContext)
	const [builtinRes, extRes, cookieRes] = await Promise.all([
		srv.apiFetch('/api/forum/ext/hello-builtin/greet', { sourceRequest: request }),
		srv.apiFetch('/api/forum/ext/hello-ext/greet', { sourceRequest: request }),
		srv.apiFetch('/api/forum/auth/demo-cookies', { sourceRequest: request }),
	])

	const builtinJson: unknown = builtinRes.ok ? await builtinRes.json() : null
	const extJson: unknown = extRes.ok ? await extRes.json() : null

	const responseHeaders = new Headers()
	copySetCookies(cookieRes.headers, responseHeaders)

	return data(
		{
			builtinGreet:
				typeof builtinJson === 'object' && builtinJson !== null && 'greeting' in builtinJson
					? String(Reflect.get(builtinJson, 'greeting'))
					: 'unavailable',
			extGreet:
				typeof extJson === 'object' && extJson !== null && 'greeting' in extJson
					? String(Reflect.get(extJson, 'greeting'))
					: null,
			actionCount: srv.getActionCount(),
		},
		{ headers: responseHeaders },
	)
}

export async function action({ context }: Route.ActionArgs) {
	const srv = context.get(pluxumServerContext)
	const nextCount = srv.incrementActionCount()
	return { ok: true, actionCount: nextCount }
}

export default function HomePage({ loaderData, actionData }: Route.ComponentProps): ReactNode {
	const currentActions = actionData?.actionCount ?? loaderData.actionCount

	return (
		<section className="space-y-4">
			<div
				className="rounded-lg border p-4"
				style={{ borderColor: 'var(--c-line)', background: 'var(--c-panel)' }}
			>
				<h1 className="text-lg font-bold">Pluxum P0 Single-Process Home</h1>
				<p data-builtin-greet="true">Built-in API: {loaderData.builtinGreet}</p>
				{loaderData.extGreet !== null ? (
					<p data-ext-greet="true">External API: {loaderData.extGreet}</p>
				) : null}
				<p data-action-count={currentActions}>Server Action Count: {currentActions}</p>
				<Form method="post" className="mt-2">
					<button
						type="submit"
						data-increment-action="true"
						className="rounded border px-3 py-1 text-sm"
					>
						Run Server Action
					</button>
				</Form>
			</div>

			<div className="space-y-2">
				<h2 className="text-sm font-semibold">Plugin Slot: home.banner</h2>
				<PluginSlot name="home.banner" />
			</div>
		</section>
	)
}
