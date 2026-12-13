import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Button, PluxumUiProvider, usePluxumUiTheme } from '../src/index'

function ThemeEcho() {
	const theme = usePluxumUiTheme()
	return (
		<Button data-testid="ui-btn" variant="primary" size="sm">
			theme:{theme}
		</Button>
	)
}

describe('@pluxum/ui shared primitives', () => {
	it('provides theme context and renders HeroUI Button cleanly', () => {
		const html = renderToStaticMarkup(
			<PluxumUiProvider theme="frost">
				<ThemeEcho />
			</PluxumUiProvider>,
		)
		expect(html).toContain('theme:frost')
		expect(html).toContain('button')
	})
})
