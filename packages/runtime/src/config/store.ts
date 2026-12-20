import { ensureRuntimeSystemSchema, type RuntimeDatabase } from '../db/driver.ts'

export interface StoredConfigRecord {
	readonly value: unknown
	readonly revision: number
}

export class ConfigRevisionConflictError extends Error {
	readonly pluginId: string
	readonly expectedRevision: number
	readonly actualRevision: number | null

	constructor(pluginId: string, expectedRevision: number, actualRevision: number | null) {
		super(
			`Config revision conflict for plugin "${pluginId}": expected ${expectedRevision}, actual ${String(actualRevision)}`,
		)
		this.name = 'ConfigRevisionConflictError'
		this.pluginId = pluginId
		this.expectedRevision = expectedRevision
		this.actualRevision = actualRevision
	}
}

export interface ConfigStore {
	get(pluginId: string): Promise<StoredConfigRecord | null>
	set(pluginId: string, value: unknown, expectedRevision?: number): Promise<StoredConfigRecord>
}

export class MemoryConfigStore implements ConfigStore {
	private readonly store = new Map<string, StoredConfigRecord>()

	async get(pluginId: string): Promise<StoredConfigRecord | null> {
		return this.store.get(pluginId) ?? null
	}

	async set(
		pluginId: string,
		value: unknown,
		expectedRevision?: number,
	): Promise<StoredConfigRecord> {
		const existing = this.store.get(pluginId)
		// Revision 0 means "no row yet", as in PgConfigStore.
		if (expectedRevision !== undefined && (existing?.revision ?? 0) !== expectedRevision) {
			throw new ConfigRevisionConflictError(pluginId, expectedRevision, existing?.revision ?? null)
		}
		const next: StoredConfigRecord = {
			value: value ?? {},
			revision: existing ? existing.revision + 1 : 1,
		}
		this.store.set(pluginId, next)
		return next
	}
}

export class PgConfigStore implements ConfigStore {
	private readonly db: RuntimeDatabase
	constructor(db: RuntimeDatabase) {
		this.db = db
	}

	async get(pluginId: string): Promise<StoredConfigRecord | null> {
		await ensureRuntimeSystemSchema(this.db)
		const res = await this.db.execute(
			`SELECT "value", "revision" FROM "pluxum"."config" WHERE "plugin_id" = $1`,
			[pluginId],
		)
		const row = res.rows[0]
		return row ? { value: row.value, revision: Number(row.revision ?? 1) } : null
	}

	async set(
		pluginId: string,
		value: unknown,
		expectedRevision?: number,
	): Promise<StoredConfigRecord> {
		await ensureRuntimeSystemSchema(this.db)
		const jsonText = JSON.stringify(value ?? {})

		return this.db.withTransaction(async (tx) => {
			if (expectedRevision === undefined) {
				const res = await tx.execute(
					`INSERT INTO "pluxum"."config" ("plugin_id", "value", "revision", "updated_at")
					 VALUES ($1, $2::jsonb, 1, now())
					 ON CONFLICT ("plugin_id") DO UPDATE
					 SET "value" = EXCLUDED."value", "revision" = "pluxum"."config"."revision" + 1, "updated_at" = now()
					 RETURNING "value", "revision"`,
					[pluginId, jsonText],
				)
				return { value: res.rows[0]?.value ?? value, revision: Number(res.rows[0]?.revision ?? 1) }
			}

			const res =
				expectedRevision === 0
					? await tx.execute(
							`INSERT INTO "pluxum"."config" ("plugin_id", "value", "revision", "updated_at")
							 VALUES ($1, $2::jsonb, 1, now()) ON CONFLICT ("plugin_id") DO NOTHING RETURNING "value", "revision"`,
							[pluginId, jsonText],
						)
					: await tx.execute(
							`UPDATE "pluxum"."config" SET "value" = $2::jsonb, "revision" = "revision" + 1, "updated_at" = now()
							 WHERE "plugin_id" = $1 AND "revision" = $3 RETURNING "value", "revision"`,
							[pluginId, jsonText, expectedRevision],
						)
			const row = res.rows[0]
			if (row) return { value: row.value, revision: Number(row.revision ?? 1) }

			const current = await tx.execute(
				`SELECT "revision" FROM "pluxum"."config" WHERE "plugin_id" = $1`,
				[pluginId],
			)
			throw new ConfigRevisionConflictError(
				pluginId,
				expectedRevision,
				current.rows[0] ? Number(current.rows[0].revision ?? 1) : null,
			)
		})
	}
}
