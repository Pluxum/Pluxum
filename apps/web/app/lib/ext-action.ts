import { useCallback } from 'react'
import { useFetcher } from 'react-router'

import type { ExtActionResult } from '@pluxum/sdk/web'

type JsonPrimitive = string | number | boolean | null
type JsonValue =
	| JsonPrimitive
	| readonly JsonValue[]
	| { readonly [key: string]: JsonValue | undefined }
type JsonObject = { readonly [key: string]: JsonValue | undefined }

/**
 * Submits JSON actions for one plugin via the `/ext/:extId/:action` route action so React Router
 * revalidates loader data automatically after writes, exposing busy/error/data/optimistic state.
 */
export function useExtAction(extId: string) {
	const fetcher = useFetcher<ExtActionResult>()
	const { submit: rawSubmit } = fetcher

	const submit = useCallback(
		(action: string, payload: JsonObject) => {
			// Strip undefined keys while keeping a plain object so `fetcher.json` stays inspectable.
			const clean: Record<string, JsonPrimitive | readonly JsonValue[] | JsonObject> = {}
			for (const [key, value] of Object.entries(payload)) {
				if (value !== undefined) clean[key] = value
			}
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- clean matches React Router's JsonObject SubmitTarget
			void rawSubmit(clean as Parameters<typeof rawSubmit>[0], {
				method: 'post',
				action: `/ext/${encodeURIComponent(extId)}/${encodeURIComponent(action)}`,
				encType: 'application/json',
			})
		},
		[extId, rawSubmit],
	)

	const busy = fetcher.state !== 'idle'
	const errorData = fetcher.state === 'idle' && fetcher.data?.ok === false ? fetcher.data : null

	return {
		submit,
		busy,
		error: errorData?.error,
		errorData,
		data: fetcher.data,
		state: fetcher.state,
		json: fetcher.json,
	}
}
