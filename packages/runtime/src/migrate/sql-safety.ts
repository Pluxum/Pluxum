import { createHash } from 'node:crypto'

export type DestructiveSqlKind =
	| 'drop-table'
	| 'drop-column'
	| 'drop-schema'
	| 'drop-index'
	| 'alter-column-type'
	| 'truncate'
	| 'delete'
	| 'update'
	| 'rename'
	/** Not one of the statements known to leave existing data alone, so it is for a person to read. */
	| 'other'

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

const STATEMENT_BREAKPOINT = '--> statement-breakpoint'

/** The parts of a migration file as they are sent to the database, with their place in the file. */
export function splitMigrationStatements(
	sql: string,
): ReadonlyArray<{ readonly text: string; readonly offset: number }> {
	let offset = 0
	return sql.split(STATEMENT_BREAKPOINT).flatMap((part) => {
		const start = offset + (part.length - part.trimStart().length)
		offset += part.length + STATEMENT_BREAKPOINT.length
		const text = part.trim()
		return text.length > 0 ? [{ text, offset: start }] : []
	})
}

/**
 * Replaces SQL comments (`--` and nested `/* ... *\/`) and quoted string literals
 * (`'...'`, backslash-escaped `E'...'`, and `$tag$...$tag$`) with spaces while preserving
 * newlines for line reporting. Double-quoted identifiers are kept (minus any `;`) but skipped
 * as a unit, so a quote character inside an identifier cannot desync literal tracking.
 */
function isIdentChar(ch: string | undefined): boolean {
	return ch !== undefined && /[\p{L}\p{N}_$]/u.test(ch)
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

		// `$` inside a name (`a$x$`) is part of it and opens no dollar quote.
		if (ch === '$' && !isIdentChar(sql[i - 1])) {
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
	['update', /^UPDATE\b|\bDO\s+UPDATE\b/i],
	[
		'rename',
		/\bRENAME\s+(?:TO|COLUMN|TABLE|CONSTRAINT|VALUE)\b|\bALTER\s+TABLE\b[\s\S]*?\bRENAME\s+(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)\s+TO\b/i,
	],
]

const NAME = String.raw`(?:"(?:[^"]|"")*"|[\p{L}_][\p{L}\p{N}_$]*)`
const QUALIFIED_NAME = String.raw`${NAME}(?:\s*\.\s*${NAME})*`

/** `ALTER TABLE` actions that add something or relax a rule, leaving stored data as it was. */
const HARMLESS_ALTER_ACTION = new RegExp(
	String.raw`^(?:ADD\b|VALIDATE\s+CONSTRAINT\b|DROP\s+CONSTRAINT\b|ALTER\s+(?:COLUMN\s+)?${NAME}\s+(?:SET\s+DEFAULT|SET\s+NOT\s+NULL|SET\s+STATISTICS|DROP\s+DEFAULT|DROP\s+NOT\s+NULL|DROP\s+IDENTITY|DROP\s+EXPRESSION|ADD\s+GENERATED)\b)`,
	'iu',
)
const ALTER_TABLE = new RegExp(
	String.raw`^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${QUALIFIED_NAME}\s+([\s\S]+)$`,
	'iu',
)

const HARMLESS_STATEMENTS: readonly RegExp[] = [
	/^CREATE\s+(?:(?:GLOBAL|LOCAL|TEMPORARY|TEMP|UNLOGGED)\s+)*TABLE\b/i,
	/^CREATE\s+(?:UNIQUE\s+)?INDEX\b/i,
	/^CREATE\s+(?:SCHEMA|TYPE|SEQUENCE|VIEW|MATERIALIZED\s+VIEW)\b/i,
	/^INSERT\s+INTO\b/i,
	// A query without a call or a target writes nothing.
	/^SELECT\b(?![\s\S]*\bINTO\b)[^()]*$/i,
	/^COMMENT\s+ON\b/i,
	/^SET\s+(?:LOCAL\s+)?(?:lock_timeout|statement_timeout)\b/i,
	/^DROP\s+(?:TRIGGER|POLICY)\b(?![\s\S]*\bCASCADE\b)/i,
]

/** Splits at the commas outside parentheses; literals are already blanked out. */
function topLevelParts(list: string): string[] {
	const parts: string[] = []
	let depth = 0
	let start = 0
	for (let i = 0; i < list.length; i += 1) {
		if (list[i] === '(') depth += 1
		else if (list[i] === ')') depth -= 1
		else if (list[i] === ',' && depth === 0) {
			parts.push(list.slice(start, i))
			start = i + 1
		}
	}
	parts.push(list.slice(start))
	return parts.map((part) => part.trim())
}

function isHarmless(statement: string): boolean {
	const actions = ALTER_TABLE.exec(statement)?.[1]
	if (actions !== undefined) {
		return topLevelParts(actions).every((action) => HARMLESS_ALTER_ACTION.test(action))
	}
	return HARMLESS_STATEMENTS.some((pattern) => pattern.test(statement))
}

function lineNumberAt(source: string, offset: number): number {
	return source.slice(0, offset).split('\n').length
}

/**
 * Lists the statements of a migration an admin has to confirm: those that drop, rewrite or rename
 * existing data, and any the scanner does not know, such as `DO` blocks and functions.
 */
export function scanDestructiveSql(sql: string): DestructiveSqlFinding[] {
	const findings: DestructiveSqlFinding[] = []

	// Cut as the runner cuts it: a `--` before the breakpoint does not hide what follows.
	for (const part of splitMigrationStatements(sql)) {
		const cleaned = stripSqlCommentsAndLiterals(part.text)
		let stmtStart = 0
		for (let i = 0; i <= cleaned.length; i += 1) {
			if (i < cleaned.length && cleaned[i] !== ';') continue
			const segment = cleaned.slice(stmtStart, i)
			const trimmed = segment.trim()
			if (trimmed.length > 0) {
				const start = part.offset + stmtStart
				const firstNonSpace = start + (segment.length - segment.trimStart().length)
				const location = {
					statement: part.text.slice(stmtStart, i).trim(),
					line: lineNumberAt(sql, firstNonSpace),
					endLine: lineNumberAt(sql, start + segment.trimEnd().length),
				}
				const kinds = DESTRUCTIVE_PATTERNS.flatMap(([kind, pattern]) =>
					pattern.test(trimmed) ? [kind] : [],
				)
				if (kinds.length === 0 && !isHarmless(trimmed)) kinds.push('other')
				findings.push(...kinds.map((kind) => ({ kind, ...location })))
			}
			stmtStart = i + 1
		}
	}

	return findings
}
