import { globSync, readFileSync } from 'node:fs'
import { dirname, matchesGlob, relative, resolve, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

// Tailwind generates only the utilities it finds in the files it scans, and by itself it scans the
// web app alone. Class names in `@pluxum/ui` and in a plugin's web entry reach the page only through
// an `@source` line in app.css, so a class used nowhere else (`size-9`, `basis-64`, a plugin's
// `lg:grid-cols-[18rem_minmax(0,1fr)]`) silently has no CSS rule.
const APP_CSS = resolve(process.cwd(), 'app/app.css')
const ROOT = resolve(dirname(APP_CSS), '../../..')

function declaredSources(): string[] {
	const css = readFileSync(APP_CSS, 'utf8')
	return [...css.matchAll(/^@source\s+'([^']+)'\s*;/gm)].map(([, source]) => {
		if (source === undefined) throw new Error('unreachable')
		return relative(ROOT, resolve(dirname(APP_CSS), source))
			.split(sep)
			.join('/')
	})
}

/** A source is a file, a glob or a directory (everything below it). */
function covers(sources: readonly string[], file: string): boolean {
	return sources.some(
		(source) => file === source || file.startsWith(`${source}/`) || matchesGlob(file, source),
	)
}

describe('app.css @source', () => {
	const sources = declaredSources()

	it('lists the shared UI package', () => {
		expect(sources).toContain('packages/ui/src')
	})

	it('covers every component file of the UI package and of the plugins web entries', () => {
		const files = [
			...globSync('packages/ui/src/**/*.tsx', { cwd: ROOT }),
			...globSync('plugins/*/src/web.tsx', { cwd: ROOT }),
			...globSync('plugins/*/src/web/**/*.tsx', { cwd: ROOT }),
		].map((file) => file.split(sep).join('/'))
		expect(files.length).toBeGreaterThan(20)
		expect(files.filter((file) => !covers(sources, file))).toEqual([])
	})
})
