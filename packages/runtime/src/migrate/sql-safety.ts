import { createHash } from 'node:crypto'

export type DestructiveSqlKind =
	| 'drop-table'
	| 'drop-column'
	| 'drop-schema'
	| 'drop-index'
	| 'alter-column-type'
	| 'truncate'
	| 'delete'
	| 'rename'

export interface DestructiveSqlFinding {
	readonly kind: DestructiveSqlKind
	readonly statement: string
	/** First and last line of the statement, without comments around it. */
	readonly line: number
	readonly endLine: number
}

export function sha256Hex(content: string): string {
	return createHash('sha256').update(content, 'utf8').digest('hex')
}

/**
 * Replaces SQL comments (`--` and nested `/* ... *\/`) and quoted string literals
 * (`'...'`, backslash-escaped `E'...'`, and `$tag$...$tag$`) with spaces while preserving
 * newlines for line reporting. Double-quoted identifiers are kept (minus any `;`) but skipped
 * as a unit, so a quote character inside an identifier cannot desync literal tracking.
 */
function isIdentChar(ch: string | undefined): boolean {
	return ch !== undefined && /[A-Za-z0-9_$]/.test(ch)
}

/** Returns the index just past the closing `"` of a quoted identifier (`""` escapes a quote). */
function findIdentifierEnd(sql: string, start: number): number {
	let i = start
	while (i < sql.length) {
		if (sql[i] === '"') {
			if (sql[i + 1] === '"') {
				i += 2
				continue
			}
			return i + 1
		}
		i += 1
	}
	return sql.length
}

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

		if ((ch === 'E' || ch === 'e') && next === "'" && !isIdentChar(sql[i - 1])) {
			// PostgreSQL escape string: `\'` and `\\` are escapes in addition to `''`.
			out += '  '
			i += 2
			while (i < len) {
				if (sql[i] === '\\' && i + 1 < len) {
					out += sql[i + 1] === '\n' ? ' \n' : '  '
					i += 2
				} else if (sql[i] === "'" && sql[i + 1] === "'") {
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

		if (ch === '"') {
			const closeIdx = findIdentifierEnd(sql, i + 1)
			out += sql.slice(i, closeIdx).replaceAll(';', ' ')
			i = closeIdx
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
					out += sql.slice(i, end).replaceAll(/[^\n]/g, ' ')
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
	[
		'drop-column',
		// `COLUMN` is optional in `ALTER TABLE ... DROP [COLUMN] [IF EXISTS] col`; other DROP
		// sub-commands (constraints, column defaults/NOT NULL/identity, ...) are excluded.
		/\bDROP\s+COLUMN\b|\bALTER\s+TABLE\b[\s\S]*?\bDROP\s+(?!(?:COLUMN|CONSTRAINT|INDEX|TABLE|TRIGGER|RULE|POLICY|DEFAULT|NOT|EXPRESSION|IDENTITY|SCHEMA|VIEW|SEQUENCE|TYPE|FUNCTION)\b)(?:IF\s+EXISTS\s+)?(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)/i,
	],
	['drop-schema', /\bDROP\s+SCHEMA\b/i],
	['drop-index', /\bDROP\s+INDEX\b/i],
	[
		'alter-column-type',
		/\bALTER\s+(?:COLUMN\s+)?(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)\s+(?:SET\s+DATA\s+)?TYPE\b/i,
	],
	['truncate', /\bTRUNCATE\b/i],
	['delete', /\bDELETE\s+FROM\b/i],
	[
		'rename',
		/\bRENAME\s+(?:TO|COLUMN|TABLE|CONSTRAINT|VALUE)\b|\bALTER\s+TABLE\b[\s\S]*?\bRENAME\s+(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)\s+TO\b/i,
	],
]

function lineNumberAt(source: string, offset: number): number {
	return source.slice(0, offset).split('\n').length
}

/**
 * Scans migration SQL for destructive DDL/DML statements (`DROP TABLE`, `DROP COLUMN`,
 * `DROP SCHEMA`, `DROP INDEX`, `ALTER COLUMN ... TYPE`, `TRUNCATE`, `DELETE FROM`,
 * and `RENAME`) for review-page highlighting.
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
			const endLine = lineNumberAt(sql, stmtStart + segment.trimEnd().length)
			const originalStatement = sql.slice(stmtStart, i).trim()

			for (const [kind, pattern] of DESTRUCTIVE_PATTERNS) {
				if (pattern.test(trimmed)) {
					findings.push({
						kind,
						statement: originalStatement,
						line,
						endLine,
					})
				}
			}
		}
		stmtStart = i + 1
	}

	return findings
}
