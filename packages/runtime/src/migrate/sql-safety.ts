import { createHash } from 'node:crypto'

export type DestructiveSqlKind =
	| 'drop-table'
	| 'drop-column'
	| 'drop-schema'
	| 'alter-column-type'
	| 'truncate'

export interface DestructiveSqlFinding {
	readonly kind: DestructiveSqlKind
	readonly statement: string
	readonly line: number
}

export function sha256Hex(content: string): string {
	return createHash('sha256').update(content, 'utf8').digest('hex')
}

/**
 * Replaces SQL comments (`--` and nested `/* ... *\/`) and quoted string literals
 * (`'...'` and `$tag$...$tag$`) with spaces while preserving newlines for line reporting.
 */
function stripSqlCommentsAndLiterals(sql: string): string {
	let out = ''
	let i = 0
	const len = sql.length

	while (i < len) {
		const ch = sql[i]
		const next = sql[i + 1]

		if (ch === '-' && next === '-') {
			out += '  '
			i += 2
			while (i < len && sql[i] !== '\n') {
				out += ' '
				i += 1
			}
			continue
		}

		if (ch === '/' && next === '*') {
			let depth = 1
			out += '  '
			i += 2
			while (i < len && depth > 0) {
				if (sql[i] === '/' && sql[i + 1] === '*') {
					depth += 1
					out += '  '
					i += 2
				} else if (sql[i] === '*' && sql[i + 1] === '/') {
					depth -= 1
					out += '  '
					i += 2
				} else {
					out += sql[i] === '\n' ? '\n' : ' '
					i += 1
				}
			}
			continue
		}

		if (ch === "'") {
			out += ' '
			i += 1
			while (i < len) {
				if (sql[i] === "'" && sql[i + 1] === "'") {
					out += '  '
					i += 2
				} else if (sql[i] === "'") {
					out += ' '
					i += 1
					break
				} else {
					out += sql[i] === '\n' ? '\n' : ' '
					i += 1
				}
			}
			continue
		}

		if (ch === '$') {
			const tagMatch = sql.slice(i).match(/^\$([A-Za-z_][A-Za-z0-9_]*)?\$/)
			if (tagMatch) {
				const tag = tagMatch[0]
				const closeIdx = sql.indexOf(tag, i + tag.length)
				if (closeIdx !== -1) {
					const end = closeIdx + tag.length
					for (let k = i; k < end; k += 1) {
						out += sql[k] === '\n' ? '\n' : ' '
					}
					i = end
					continue
				}
			}
		}

		out += ch
		i += 1
	}

	return out
}

const DESTRUCTIVE_PATTERNS: ReadonlyArray<readonly [DestructiveSqlKind, RegExp]> = [
	['drop-table', /\bDROP\s+TABLE\b/i],
	['drop-column', /\bDROP\s+COLUMN\b/i],
	['drop-schema', /\bDROP\s+SCHEMA\b/i],
	[
		'alter-column-type',
		/\bALTER\s+(?:COLUMN\s+)?(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)\s+(?:SET\s+DATA\s+)?TYPE\b/i,
	],
	['truncate', /\bTRUNCATE\b/i],
]

function lineNumberAt(source: string, offset: number): number {
	let line = 1
	for (let i = 0; i < offset; i += 1) {
		if (source[i] === '\n') line += 1
	}
	return line
}

/**
 * Scans migration SQL for destructive DDL statements (`DROP TABLE`, `DROP COLUMN`,
 * `DROP SCHEMA`, `ALTER COLUMN ... TYPE`, `TRUNCATE`) for review-page highlighting.
 */
export function scanDestructiveSql(sql: string): DestructiveSqlFinding[] {
	const cleaned = stripSqlCommentsAndLiterals(sql)
	const findings: DestructiveSqlFinding[] = []

	let stmtStart = 0
	for (let i = 0; i <= cleaned.length; i += 1) {
		if (i < cleaned.length && cleaned[i] !== ';') continue
		const segment = cleaned.slice(stmtStart, i)
		const trimmed = segment.trim()
		if (trimmed.length > 0) {
			const firstNonSpaceOffset = stmtStart + (segment.length - segment.trimStart().length)
			const line = lineNumberAt(sql, firstNonSpaceOffset)
			const originalStatement = sql.slice(stmtStart, i).trim()

			for (const [kind, pattern] of DESTRUCTIVE_PATTERNS) {
				if (pattern.test(trimmed)) {
					findings.push({
						kind,
						statement: originalStatement,
						line,
					})
				}
			}
		}
		stmtStart = i + 1
	}

	return findings
}
