import { ensureRuntimeSystemSchema, type RuntimeDatabase } from '../db/driver.ts'
import { parseOrigin, type PluginOrigin } from './origin.ts'

export interface StoredPluginRecord {
	readonly id: string
	readonly version: string
	readonly source: string
	readonly enabled: boolean
	readonly status: string
	readonly error: string | null
	readonly updatedAt: Date
}

export interface UpsertPluginInput {
	readonly id: string
	readonly version: string
	readonly source: string
	readonly enabled?: boolean
	readonly status?: string
	readonly error?: string | null
	readonly updatedAt?: Date
}

export interface StoredPluginVersionRecord {
	readonly pluginId: string
	readonly version: string
	readonly integrity: string | null
	readonly manifest: Record<string, unknown>
	/** `null` for versions installed before origins were kept. */
	readonly origin: PluginOrigin | null
	readonly installedAt: Date
	readonly active: boolean
}

export interface RecordPluginVersionInput {
	readonly pluginId: string
	readonly version: string
	readonly integrity?: string | null
	readonly manifest: Record<string, unknown>
	readonly origin?: PluginOrigin | null
	readonly installedAt?: Date
	readonly active?: boolean
}

export interface PluginRegistryStore {
	upsertPlugin(input: UpsertPluginInput): Promise<StoredPluginRecord>
	getPlugin(id: string): Promise<StoredPluginRecord | null>
	listPlugins(): Promise<readonly StoredPluginRecord[]>
	recordVersion(input: RecordPluginVersionInput): Promise<StoredPluginVersionRecord>
	listVersions(pluginId: string): Promise<readonly StoredPluginVersionRecord[]>
	getVersion(pluginId: string, version: string): Promise<StoredPluginVersionRecord | null>
	setActiveVersion(pluginId: string, version: string): Promise<StoredPluginVersionRecord | null>
	deleteVersion(pluginId: string, version: string): Promise<boolean>
	deletePlugin(id: string): Promise<boolean>
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function cloneManifest(manifest: Record<string, unknown>): Record<string, unknown> {
	const parsed: unknown = JSON.parse(JSON.stringify(manifest))
	return isRecord(parsed) ? parsed : {}
}

function clonePlugin(record: StoredPluginRecord): StoredPluginRecord {
	return {
		...record,
		updatedAt: new Date(record.updatedAt.getTime()),
	}
}

function cloneVersion(record: StoredPluginVersionRecord): StoredPluginVersionRecord {
	return {
		...record,
		manifest: cloneManifest(record.manifest),
		installedAt: new Date(record.installedAt.getTime()),
	}
}

function toDate(value: unknown): Date {
	if (value instanceof Date) return new Date(value.getTime())
	if (typeof value === 'string' || typeof value === 'number') {
		const parsed = new Date(value)
		if (!Number.isNaN(parsed.getTime())) return parsed
	}
	return new Date(0)
}

function toStringOrEmpty(value: unknown): string {
	return typeof value === 'string' ? value : ''
}

function toNullableString(value: unknown): string | null {
	return typeof value === 'string' ? value : null
}

function rowToPluginRecord(row: Readonly<Record<string, unknown>>): StoredPluginRecord {
	return {
		id: toStringOrEmpty(row.id),
		version: toStringOrEmpty(row.version),
		source: toStringOrEmpty(row.source),
		enabled: Boolean(row.enabled),
		status: toStringOrEmpty(row.status),
		error: toNullableString(row.error),
		updatedAt: toDate(row.updated_at),
	}
}

function rowToVersionRecord(row: Readonly<Record<string, unknown>>): StoredPluginVersionRecord {
	const rawManifest = row.manifest
	const manifest = isRecord(rawManifest) ? cloneManifest(rawManifest) : {}
	return {
		pluginId: toStringOrEmpty(row.plugin_id),
		version: toStringOrEmpty(row.version),
		integrity: toNullableString(row.integrity),
		manifest,
		origin: parseOrigin(row.origin),
		installedAt: toDate(row.installed_at),
		active: Boolean(row.active),
	}
}

function versionKey(pluginId: string, version: string): string {
	return `${pluginId}\0${version}`
}

export class MemoryPluginRegistryStore implements PluginRegistryStore {
	private readonly plugins = new Map<string, StoredPluginRecord>()
	private readonly versions = new Map<string, StoredPluginVersionRecord>()

	async upsertPlugin(input: UpsertPluginInput): Promise<StoredPluginRecord> {
		const existing = this.plugins.get(input.id)
		const record: StoredPluginRecord = {
			id: input.id,
			version: input.version,
			source: input.source,
			enabled: input.enabled ?? existing?.enabled ?? true,
			status: input.status ?? existing?.status ?? 'registered',
			error: input.error === undefined ? (existing?.error ?? null) : input.error,
			updatedAt: input.updatedAt ? new Date(input.updatedAt.getTime()) : new Date(),
		}
		this.plugins.set(input.id, record)
		return clonePlugin(record)
	}

	async getPlugin(id: string): Promise<StoredPluginRecord | null> {
		const record = this.plugins.get(id)
		return record ? clonePlugin(record) : null
	}

	async listPlugins(): Promise<readonly StoredPluginRecord[]> {
		return [...this.plugins.values()].toSorted((a, b) => a.id.localeCompare(b.id)).map(clonePlugin)
	}

	async recordVersion(input: RecordPluginVersionInput): Promise<StoredPluginVersionRecord> {
		const active = input.active ?? false
		if (active) {
			for (const [key, entry] of this.versions) {
				if (entry.pluginId === input.pluginId && entry.version !== input.version && entry.active) {
					this.versions.set(key, { ...entry, active: false })
				}
			}
		}
		const record: StoredPluginVersionRecord = {
			pluginId: input.pluginId,
			version: input.version,
			integrity: input.integrity ?? null,
			manifest: cloneManifest(input.manifest),
			origin: input.origin ?? null,
			installedAt: input.installedAt ? new Date(input.installedAt.getTime()) : new Date(),
			active,
		}
		this.versions.set(versionKey(input.pluginId, input.version), record)
		return cloneVersion(record)
	}

	async listVersions(pluginId: string): Promise<readonly StoredPluginVersionRecord[]> {
		return [...this.versions.values()]
			.filter((entry) => entry.pluginId === pluginId)
			.toSorted(
				(a, b) =>
					b.installedAt.getTime() - a.installedAt.getTime() || b.version.localeCompare(a.version),
			)
			.map(cloneVersion)
	}

	async getVersion(pluginId: string, version: string): Promise<StoredPluginVersionRecord | null> {
		const record = this.versions.get(versionKey(pluginId, version))
		return record ? cloneVersion(record) : null
	}

	async setActiveVersion(
		pluginId: string,
		version: string,
	): Promise<StoredPluginVersionRecord | null> {
		const targetKey = versionKey(pluginId, version)
		const target = this.versions.get(targetKey)
		if (!target) return null

		for (const [key, entry] of this.versions) {
			if (entry.pluginId === pluginId && entry.version !== version && entry.active) {
				this.versions.set(key, { ...entry, active: false })
			}
		}
		const activated: StoredPluginVersionRecord = { ...target, active: true }
		this.versions.set(targetKey, activated)
		return cloneVersion(activated)
	}

	async deleteVersion(pluginId: string, version: string): Promise<boolean> {
		return this.versions.delete(versionKey(pluginId, version))
	}

	async deletePlugin(id: string): Promise<boolean> {
		for (const [key, entry] of this.versions) {
			if (entry.pluginId === id) {
				this.versions.delete(key)
			}
		}
		return this.plugins.delete(id)
	}
}

export class PgPluginRegistryStore implements PluginRegistryStore {
	private readonly db: RuntimeDatabase

	constructor(db: RuntimeDatabase) {
		this.db = db
	}

	async upsertPlugin(input: UpsertPluginInput): Promise<StoredPluginRecord> {
		await ensureRuntimeSystemSchema(this.db)
		const enabled = input.enabled ?? true
		const status = input.status ?? 'registered'
		const error = input.error ?? null
		const updatedAt = input.updatedAt ? new Date(input.updatedAt.getTime()) : new Date()

		const res = await this.db.execute(
			`INSERT INTO "pluxum"."plugins" ("id", "version", "source", "enabled", "status", "error", "updated_at")
			 VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz)
			 ON CONFLICT ("id") DO UPDATE
			 SET "version" = EXCLUDED."version",
			     "source" = EXCLUDED."source",
			     "enabled" = EXCLUDED."enabled",
			     "status" = EXCLUDED."status",
			     "error" = EXCLUDED."error",
			     "updated_at" = EXCLUDED."updated_at"
			 RETURNING "id", "version", "source", "enabled", "status", "error", "updated_at"`,
			[input.id, input.version, input.source, enabled, status, error, updatedAt.toISOString()],
		)
		const row = res.rows[0]
		if (!row) {
			return {
				id: input.id,
				version: input.version,
				source: input.source,
				enabled,
				status,
				error,
				updatedAt,
			}
		}
		return rowToPluginRecord(row)
	}

	async getPlugin(id: string): Promise<StoredPluginRecord | null> {
		await ensureRuntimeSystemSchema(this.db)
		const res = await this.db.execute(
			`SELECT "id", "version", "source", "enabled", "status", "error", "updated_at"
			 FROM "pluxum"."plugins"
			 WHERE "id" = $1`,
			[id],
		)
		const row = res.rows[0]
		return row ? rowToPluginRecord(row) : null
	}

	async listPlugins(): Promise<readonly StoredPluginRecord[]> {
		await ensureRuntimeSystemSchema(this.db)
		const res = await this.db.execute(
			`SELECT "id", "version", "source", "enabled", "status", "error", "updated_at"
			 FROM "pluxum"."plugins"
			 ORDER BY "id" ASC`,
		)
		return res.rows.map(rowToPluginRecord)
	}

	async recordVersion(input: RecordPluginVersionInput): Promise<StoredPluginVersionRecord> {
		await ensureRuntimeSystemSchema(this.db)
		const integrity = input.integrity ?? null
		const manifest = cloneManifest(input.manifest)
		const manifestJson = JSON.stringify(manifest)
		const origin = input.origin ?? null
		const installedAt = input.installedAt ? new Date(input.installedAt.getTime()) : new Date()
		const active = input.active ?? false

		return this.db.withTransaction(async (tx) => {
			if (active) {
				await tx.execute(
					`UPDATE "pluxum"."plugin_versions"
					 SET "active" = false
					 WHERE "plugin_id" = $1 AND "version" <> $2 AND "active" = true`,
					[input.pluginId, input.version],
				)
			}
			const res = await tx.execute(
				`INSERT INTO "pluxum"."plugin_versions" ("plugin_id", "version", "integrity", "manifest", "origin", "installed_at", "active")
				 VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6::timestamptz, $7)
				 ON CONFLICT ("plugin_id", "version") DO UPDATE
				 SET "integrity" = EXCLUDED."integrity",
				     "manifest" = EXCLUDED."manifest",
				     "origin" = EXCLUDED."origin",
				     "installed_at" = EXCLUDED."installed_at",
				     "active" = EXCLUDED."active"
				 RETURNING "plugin_id", "version", "integrity", "manifest", "origin", "installed_at", "active"`,
				[
					input.pluginId,
					input.version,
					integrity,
					manifestJson,
					origin === null ? null : JSON.stringify(origin),
					installedAt.toISOString(),
					active,
				],
			)
			const row = res.rows[0]
			if (!row) {
				return {
					pluginId: input.pluginId,
					version: input.version,
					integrity,
					manifest,
					origin,
					installedAt,
					active,
				}
			}
			return rowToVersionRecord(row)
		})
	}

	async listVersions(pluginId: string): Promise<readonly StoredPluginVersionRecord[]> {
		await ensureRuntimeSystemSchema(this.db)
		const res = await this.db.execute(
			`SELECT "plugin_id", "version", "integrity", "manifest", "origin", "installed_at", "active"
			 FROM "pluxum"."plugin_versions"
			 WHERE "plugin_id" = $1
			 ORDER BY "installed_at" DESC, "version" DESC`,
			[pluginId],
		)
		return res.rows.map(rowToVersionRecord)
	}

	async getVersion(pluginId: string, version: string): Promise<StoredPluginVersionRecord | null> {
		await ensureRuntimeSystemSchema(this.db)
		const res = await this.db.execute(
			`SELECT "plugin_id", "version", "integrity", "manifest", "origin", "installed_at", "active"
			 FROM "pluxum"."plugin_versions"
			 WHERE "plugin_id" = $1 AND "version" = $2`,
			[pluginId, version],
		)
		const row = res.rows[0]
		return row ? rowToVersionRecord(row) : null
	}

	async setActiveVersion(
		pluginId: string,
		version: string,
	): Promise<StoredPluginVersionRecord | null> {
		await ensureRuntimeSystemSchema(this.db)
		return this.db.withTransaction(async (tx) => {
			const existing = await tx.execute(
				`SELECT "plugin_id", "version"
				 FROM "pluxum"."plugin_versions"
				 WHERE "plugin_id" = $1 AND "version" = $2`,
				[pluginId, version],
			)
			if (!existing.rows[0]) return null

			await tx.execute(
				`UPDATE "pluxum"."plugin_versions"
				 SET "active" = false
				 WHERE "plugin_id" = $1 AND "version" <> $2 AND "active" = true`,
				[pluginId, version],
			)
			const updated = await tx.execute(
				`UPDATE "pluxum"."plugin_versions"
				 SET "active" = true
				 WHERE "plugin_id" = $1 AND "version" = $2
				 RETURNING "plugin_id", "version", "integrity", "manifest", "origin", "installed_at", "active"`,
				[pluginId, version],
			)
			const row = updated.rows[0]
			return row ? rowToVersionRecord(row) : null
		})
	}

	async deleteVersion(pluginId: string, version: string): Promise<boolean> {
		await ensureRuntimeSystemSchema(this.db)
		const res = await this.db.execute(
			`DELETE FROM "pluxum"."plugin_versions" WHERE "plugin_id" = $1 AND "version" = $2 RETURNING "version"`,
			[pluginId, version],
		)
		return res.rows.length > 0
	}

	async deletePlugin(id: string): Promise<boolean> {
		await ensureRuntimeSystemSchema(this.db)
		return this.db.withTransaction(async (tx) => {
			await tx.execute(`DELETE FROM "pluxum"."plugin_versions" WHERE "plugin_id" = $1`, [id])
			const res = await tx.execute(
				`DELETE FROM "pluxum"."plugins" WHERE "id" = $1 RETURNING "id"`,
				[id],
			)
			return res.rows.length > 0
		})
	}
}
