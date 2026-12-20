import { randomUUID } from 'node:crypto'
import { ensureRuntimeSystemSchema, type RuntimeDatabase } from '../db/driver.ts'

export const DEFAULT_AUDIT_LOG_LIMIT = 50
export const MAX_AUDIT_LOG_LIMIT = 200

/** Canonical hyphenated UUID (any version), matching what `"audit_log"."id" uuid` accepts. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface AuditLogEntry {
	readonly id: string
	readonly actorId: string | null
	readonly action: string
	readonly targetType: string
	readonly targetId: string
	readonly detail: Record<string, unknown> | null
	readonly createdAt: Date
}

export interface RecordAuditLogInput {
	readonly id?: string
	readonly actorId?: string | null
	readonly action: string
	readonly targetType: string
	readonly targetId: string
	readonly detail?: Record<string, unknown> | null
	readonly createdAt?: Date
}

export interface AuditLogFilter {
	readonly actorId?: string
	/** Exact match; when ending with `*`, matches any action with the preceding prefix. */
	readonly action?: string
	readonly targetType?: string
	readonly targetId?: string
	readonly since?: Date
	readonly until?: Date
	/** Bounded to `[1, MAX_AUDIT_LOG_LIMIT]`; defaults to `DEFAULT_AUDIT_LOG_LIMIT`. */
	readonly limit?: number
	/** Clamped to `>= 0`; defaults to `0`. */
	readonly offset?: number
}

export interface AuditLogPage {
	readonly entries: readonly AuditLogEntry[]
	readonly total: number
	readonly limit: number
	readonly offset: number
}

export interface AuditLogStore {
	record(input: RecordAuditLogInput): Promise<AuditLogEntry>
	list(filter?: AuditLogFilter): Promise<AuditLogPage>
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function cloneDetail(
	detail: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null {
	if (detail === undefined || detail === null) return null
	const parsed: unknown = JSON.parse(JSON.stringify(detail))
	return isRecord(parsed) ? parsed : null
}

function normalizeLimit(raw: number | undefined): number {
	if (raw === undefined || !Number.isFinite(raw)) return DEFAULT_AUDIT_LOG_LIMIT
	return Math.min(MAX_AUDIT_LOG_LIMIT, Math.max(1, Math.trunc(raw)))
}

function normalizeOffset(raw: number | undefined): number {
	if (raw === undefined || !Number.isFinite(raw)) return 0
	return Math.max(0, Math.trunc(raw))
}

function matchesAction(action: string, filterAction: string): boolean {
	if (filterAction.endsWith('*')) {
		return action.startsWith(filterAction.slice(0, -1))
	}
	return action === filterAction
}

function escapeLikePrefix(prefix: string): string {
	return prefix.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_')
}

function toDate(value: unknown): Date {
	if (value instanceof Date) return new Date(value.getTime())
	if (typeof value === 'string' || typeof value === 'number') {
		const parsed = new Date(value)
		if (!Number.isNaN(parsed.getTime())) return parsed
	}
	return new Date(0)
}

function toNullableString(value: unknown): string | null {
	return typeof value === 'string' ? value : null
}

function toStringOrEmpty(value: unknown): string {
	return typeof value === 'string' ? value : ''
}

function rowToAuditLogEntry(row: Readonly<Record<string, unknown>>): AuditLogEntry {
	const rawDetail = row.detail
	const detail = isRecord(rawDetail) ? cloneDetail(rawDetail) : null
	return {
		id: toStringOrEmpty(row.id),
		actorId: toNullableString(row.actor_id),
		action: toStringOrEmpty(row.action),
		targetType: toStringOrEmpty(row.target_type),
		targetId: toStringOrEmpty(row.target_id),
		detail,
		createdAt: toDate(row.created_at),
	}
}

function cloneEntry(entry: AuditLogEntry): AuditLogEntry {
	return {
		...entry,
		detail: cloneDetail(entry.detail),
		createdAt: new Date(entry.createdAt.getTime()),
	}
}

export class MemoryAuditLogStore implements AuditLogStore {
	private readonly entries: AuditLogEntry[] = []

	async record(input: RecordAuditLogInput): Promise<AuditLogEntry> {
		const entry: AuditLogEntry = {
			id: input.id ?? randomUUID(),
			actorId: input.actorId ?? null,
			action: input.action,
			targetType: input.targetType,
			targetId: input.targetId,
			detail: cloneDetail(input.detail),
			createdAt: input.createdAt ? new Date(input.createdAt.getTime()) : new Date(),
		}
		this.entries.push(entry)
		return cloneEntry(entry)
	}

	async list(filter: AuditLogFilter = {}): Promise<AuditLogPage> {
		const limit = normalizeLimit(filter.limit)
		const offset = normalizeOffset(filter.offset)
		const sinceMs = filter.since?.getTime()
		const untilMs = filter.until?.getTime()

		const matched = this.entries
			.filter((entry) => {
				if (filter.actorId !== undefined && entry.actorId !== filter.actorId) return false
				if (filter.action !== undefined && !matchesAction(entry.action, filter.action)) return false
				if (filter.targetType !== undefined && entry.targetType !== filter.targetType) return false
				if (filter.targetId !== undefined && entry.targetId !== filter.targetId) return false
				const ts = entry.createdAt.getTime()
				if (sinceMs !== undefined && ts < sinceMs) return false
				if (untilMs !== undefined && ts > untilMs) return false
				return true
			})
			.toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id))

		return {
			entries: matched.slice(offset, offset + limit).map(cloneEntry),
			total: matched.length,
			limit,
			offset,
		}
	}
}

export class PgAuditLogStore implements AuditLogStore {
	private readonly db: RuntimeDatabase
	constructor(db: RuntimeDatabase) {
		this.db = db
	}

	async record(input: RecordAuditLogInput): Promise<AuditLogEntry> {
		if (input.id !== undefined && !UUID_RE.test(input.id)) {
			throw new TypeError(`Audit log id must be a UUID, got ${JSON.stringify(input.id)}`)
		}
		await ensureRuntimeSystemSchema(this.db)
		const id = input.id ?? randomUUID()
		const actorId = input.actorId ?? null
		const detail = cloneDetail(input.detail)
		const detailJson = detail === null ? null : JSON.stringify(detail)
		const createdAt = input.createdAt ? new Date(input.createdAt.getTime()) : new Date()

		const res = await this.db.execute(
			`INSERT INTO "pluxum"."audit_log" ("id", "actor_id", "action", "target_type", "target_id", "detail", "created_at")
			 VALUES ($1::uuid, $2, $3, $4, $5, $6::jsonb, $7::timestamptz)
			 RETURNING "id", "actor_id", "action", "target_type", "target_id", "detail", "created_at"`,
			[
				id,
				actorId,
				input.action,
				input.targetType,
				input.targetId,
				detailJson,
				createdAt.toISOString(),
			],
		)
		const row = res.rows[0]
		if (!row) {
			return {
				id,
				actorId,
				action: input.action,
				targetType: input.targetType,
				targetId: input.targetId,
				detail,
				createdAt,
			}
		}
		return rowToAuditLogEntry(row)
	}

	async list(filter: AuditLogFilter = {}): Promise<AuditLogPage> {
		await ensureRuntimeSystemSchema(this.db)
		const limit = normalizeLimit(filter.limit)
		const offset = normalizeOffset(filter.offset)
		const conditions: string[] = []
		const params: unknown[] = []

		const pushParam = (value: unknown): string => {
			params.push(value)
			return `$${params.length}`
		}

		if (filter.actorId !== undefined) {
			conditions.push(`"actor_id" = ${pushParam(filter.actorId)}`)
		}
		if (filter.action !== undefined) {
			if (filter.action.endsWith('*')) {
				const pattern = `${escapeLikePrefix(filter.action.slice(0, -1))}%`
				conditions.push(`"action" LIKE ${pushParam(pattern)} ESCAPE '\\'`)
			} else {
				conditions.push(`"action" = ${pushParam(filter.action)}`)
			}
		}
		if (filter.targetType !== undefined) {
			conditions.push(`"target_type" = ${pushParam(filter.targetType)}`)
		}
		if (filter.targetId !== undefined) {
			conditions.push(`"target_id" = ${pushParam(filter.targetId)}`)
		}
		if (filter.since !== undefined) {
			conditions.push(`"created_at" >= ${pushParam(filter.since.toISOString())}::timestamptz`)
		}
		if (filter.until !== undefined) {
			conditions.push(`"created_at" <= ${pushParam(filter.until.toISOString())}::timestamptz`)
		}

		const whereSql = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : ''
		const countRes = await this.db.execute(
			`SELECT COUNT(*)::int AS "total" FROM "pluxum"."audit_log"${whereSql}`,
			params,
		)
		const totalRaw = countRes.rows[0]?.total
		const total = typeof totalRaw === 'number' ? totalRaw : Number(totalRaw ?? 0)

		const pageParams = [...params, limit, offset]
		const limitPlaceholder = `$${params.length + 1}`
		const offsetPlaceholder = `$${params.length + 2}`
		const rowsRes = await this.db.execute(
			`SELECT "id", "actor_id", "action", "target_type", "target_id", "detail", "created_at"
			 FROM "pluxum"."audit_log"${whereSql}
			 ORDER BY "created_at" DESC, "id" DESC
			 LIMIT ${limitPlaceholder} OFFSET ${offsetPlaceholder}`,
			pageParams,
		)

		return {
			entries: rowsRes.rows.map(rowToAuditLogEntry),
			total: Number.isFinite(total) ? total : 0,
			limit,
			offset,
		}
	}
}

export function serializeAuditLogJson(entries: readonly AuditLogEntry[]): string {
	return JSON.stringify(
		entries.map((entry) => ({
			id: entry.id,
			actorId: entry.actorId,
			action: entry.action,
			targetType: entry.targetType,
			targetId: entry.targetId,
			detail: entry.detail,
			createdAt: entry.createdAt.toISOString(),
		})),
		null,
		2,
	)
}

const FORMULA_TRIGGER_RE = /^[=+\-@\t\r]/

function escapeCsvCell(value: string): string {
	const neutralized = FORMULA_TRIGGER_RE.test(value) ? `'${value}` : value
	if (
		neutralized.includes(',') ||
		neutralized.includes('"') ||
		neutralized.includes('\n') ||
		neutralized.includes('\r')
	) {
		return `"${neutralized.replaceAll('"', '""')}"`
	}
	return neutralized
}

const CSV_HEADER = 'id,actor_id,action,target_type,target_id,detail,created_at'

/**
 * Serializes audit log entries as RFC 4180 CSV with formula-injection neutralization.
 */
export function serializeAuditLogCsv(entries: readonly AuditLogEntry[]): string {
	const lines = [CSV_HEADER]
	for (const entry of entries) {
		const row = [
			entry.id,
			entry.actorId ?? '',
			entry.action,
			entry.targetType,
			entry.targetId,
			entry.detail === null ? '' : JSON.stringify(entry.detail),
			entry.createdAt.toISOString(),
		]
		lines.push(row.map(escapeCsvCell).join(','))
	}
	return `${lines.join('\r\n')}\r\n`
}
