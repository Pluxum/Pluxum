import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// pg 8 warns (`Calling client.query() when the client is already executing a query`) and pg 9 will
// refuse a second query on a client that is still busy. A transaction callback owns one client,
// so it must not fan queries out with `Promise.all` and friends. PGlite serializes everything
// and hides the mistake, so the sources are checked instead.

const ROOT = resolve(import.meta.dirname, '../../..')
const FAN_OUT = /Promise\.(?:all|allSettled|race|any)\b|\.map\(\s*async\b|forEach\(\s*async\b/u

function sourcesUnder(dir: string): string[] {
	const found: string[] = []
	for (const name of readdirSync(dir)) {
		if (name === 'node_modules' || name === 'dist' || name === 'web') continue
		const path = join(dir, name)
		if (statSync(path).isDirectory()) found.push(...sourcesUnder(path))
		else if (path.endsWith('.ts') && !path.endsWith('.d.ts')) found.push(path)
	}
	return found
}

/** The text between the parentheses of the call that opens at `open` (a `(`). */
function callBody(source: string, open: number): string {
	let depth = 0
	for (let index = open; index < source.length; index += 1) {
		const char = source[index]
		if (char === '(') depth += 1
		else if (char === ')') {
			depth -= 1
			if (depth === 0) return source.slice(open, index)
		}
	}
	return source.slice(open)
}

/** `file:line` of every fan-out inside a `transaction(...)` / `withTransaction(...)` callback. */
function fanOutsInTransactions(source: string, file: string): string[] {
	const hits: string[] = []
	for (const call of source.matchAll(/\b(?:with)?[Tt]ransaction\(/gu)) {
		const open = call.index + call[0].length - 1
		const match = FAN_OUT.exec(callBody(source, open))
		if (match !== null) {
			const line = source.slice(0, open + match.index).split('\n').length
			hits.push(`${file}:${line}`)
		}
	}
	return hits
}

describe('transactions run one query at a time', () => {
	it('flags a fan-out inside a transaction callback', () => {
		const bad = `await db.transaction((tx) => Promise.all(ids.map((id) => tx.insert(t).values({ id }))))`
		expect(fanOutsInTransactions(bad, 'bad.ts')).toEqual(['bad.ts:1'])
		const good = `await db.transaction(async (tx) => { for (const id of ids) await tx.insert(t).values({ id }) })\nawait Promise.all(a)`
		expect(fanOutsInTransactions(good, 'good.ts')).toEqual([])
	})

	it('no runtime or plugin source fans queries out on a transaction client', () => {
		const dirs = [
			join(ROOT, 'packages/runtime/src'),
			...readdirSync(join(ROOT, 'plugins')).map((name) => join(ROOT, 'plugins', name, 'src')),
		]
		const hits = dirs
			.flatMap((dir) => {
				try {
					return sourcesUnder(dir)
				} catch {
					return []
				}
			})
			.flatMap((file) => fanOutsInTransactions(readFileSync(file, 'utf8'), relative(ROOT, file)))
		expect(hits).toEqual([])
	})
})
