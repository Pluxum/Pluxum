// React Router's default Node entry with two differences for installed plugins: React writes the
// import map ahead of every module preload, and an error contained by a Suspense boundary (one
// plugin's component) no longer turns the whole page into a 500.
import { PassThrough } from 'node:stream'
import { createReadableStreamFromReadable } from '@react-router/node'
import { isbot } from 'isbot'
import { renderToPipeableStream } from 'react-dom/server'
import { ServerRouter, type EntryContext, type RouterContextProvider } from 'react-router'

import { pluxumServerContext } from './server-context'

export const streamTimeout = 5_000

export default function handleRequest(
	request: Request,
	status: number,
	headers: Headers,
	routerContext: EntryContext,
	loadContext: RouterContextProvider,
): Response | Promise<Response> {
	if (request.method.toUpperCase() === 'HEAD') return new Response(null, { status, headers })

	const { runtime, importMap } = loadContext.get(pluxumServerContext)
	const userAgent = request.headers.get('user-agent')
	// Crawlers get the page in one piece.
	const readyOption = userAgent && isbot(userAgent) ? 'onAllReady' : 'onShellReady'

	return new Promise((resolve, reject) => {
		// Until the shell is out, an error may be the shell's own, which React Router logs itself.
		let earlyErrors: unknown[] | null = []
		const { pipe, abort } = renderToPipeableStream(
			<ServerRouter context={routerContext} url={request.url} />,
			{
				importMap:
					importMap !== null && runtime.listWebFrontends().length > 0 ? importMap : undefined,
				[readyOption]() {
					for (const error of earlyErrors ?? []) console.error(error)
					earlyErrors = null
					const body = new PassThrough({
						final(callback) {
							clearTimeout(timer)
							callback()
						},
					})
					headers.set('Content-Type', 'text/html')
					pipe(body)
					resolve(new Response(createReadableStreamFromReadable(body), { status, headers }))
				},
				onShellError(error: unknown) {
					clearTimeout(timer)
					reject(error)
				},
				onError(error: unknown) {
					if (earlyErrors) earlyErrors.push(error)
					else console.error(error)
				},
			},
		)
		// Later than the data stream's own timeout, so its rejected boundaries still get out.
		const timer = setTimeout(abort, streamTimeout + 1000)
	})
}
