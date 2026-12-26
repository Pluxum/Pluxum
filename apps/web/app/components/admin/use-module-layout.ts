// The module grouping as this admin sees it: a change shows at once and is saved behind it.

import { useLingui } from '@lingui/react/macro'
import { useRef, useState } from 'react'
import { useRevalidator } from 'react-router'

import { describeAdminRuntimeError, mutateAdminRuntimeJson } from '../../lib/admin-p4'
import type { ModuleLayout, StoredModuleLayout } from '../../lib/module-layout'

export function useModuleLayout(stored: StoredModuleLayout, fallback: ModuleLayout) {
	const revalidator = useRevalidator()
	const { i18n } = useLingui()
	const [mine, setMine] = useState<Readonly<{ layout: ModuleLayout; revision: number }>>()
	const [error, setError] = useState<string>()
	// Saves go one after another, each on top of the revision the one before it got.
	const saved = useRef(0)
	const queue = useRef<Promise<void>>(Promise.resolve())

	const current = mine !== undefined && mine.revision >= stored.revision ? mine : undefined
	const layout = current?.layout ?? stored.layout ?? fallback

	const save = (next: ModuleLayout) => {
		setError(undefined)
		setMine({ layout: next, revision: Math.max(saved.current, stored.revision) })
		const earlier = queue.current
		queue.current = (async () => {
			await earlier
			const result = await mutateAdminRuntimeJson<{ revision: number }>('/admin/module-layout', {
				method: 'PUT',
				body: JSON.stringify({
					layout: next,
					expectedRevision: Math.max(saved.current, stored.revision),
				}),
			})
			if (result.ok) {
				saved.current = result.data.revision
				// What shows is what is stored now, so the next load does not count as newer.
				setMine((shown) => shown && { ...shown, revision: result.data.revision })
				return
			}
			setError(describeAdminRuntimeError(i18n, result))
			setMine(undefined)
			await revalidator.revalidate()
		})()
	}

	return { layout, save, error }
}
