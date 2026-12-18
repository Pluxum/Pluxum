// A field that keeps a draft is controlled, so text typed while the page is still hydrating has to
// be adopted by it instead of being overwritten with the empty state the server rendered.
import { I18nProvider } from '@lingui/react'
import { PluxumUiProvider, TextInputField } from '@pluxum/ui'
import { act } from 'react'
import { hydrateRoot } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createI18n } from '../app/lib/i18n'

function Field({ draftKey, defaultValue }: { draftKey?: string; defaultValue?: string }) {
	return (
		<I18nProvider i18n={createI18n()}>
			<PluxumUiProvider>
				<TextInputField name="title" label="标题" draftKey={draftKey} defaultValue={defaultValue} />
			</PluxumUiProvider>
		</I18nProvider>
	)
}

describe('TextInputField hydration', () => {
	let container: HTMLDivElement
	beforeEach(() => {
		Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
		container = document.createElement('div')
		document.body.append(container)
	})
	afterEach(() => container.remove())

	const errors: string[] = []

	async function typeBeforeHydrating(draftKey: string | undefined) {
		container.innerHTML = renderToString(<Field draftKey={draftKey} />)
		const input = container.querySelector('input')
		if (input === null) throw new Error('no input rendered')
		// The visitor types into the server-rendered field before the bundle has loaded.
		input.value = '早到的标题'
		let root!: ReturnType<typeof hydrateRoot>
		await act(async () => {
			root = hydrateRoot(container, <Field draftKey={draftKey} />, {
				onRecoverableError: (error) => errors.push(String(error)),
			})
		})
		// Anything that renders the field again (a draft arriving, a sibling updating) must keep it.
		await act(async () => {
			root.render(<Field draftKey={draftKey} />)
		})
		expect(errors).toEqual([])
		const kept = container.querySelector('input')?.value
		await act(async () => root.unmount())
		return kept
	}

	it('keeps what was typed before hydration in a field that keeps a draft', async () => {
		expect(await typeBeforeHydrating('topic:title')).toBe('早到的标题')
	})
})
