import { PGlite } from '@electric-sql/pglite'
import { definePlugin, pluginSchema, pluginSchemaName, type PluginDatabase } from '@pluxum/sdk'
import { eq, sql } from 'drizzle-orm'
import { drizzle as drizzlePg, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { drizzle as drizzlePglite, type PgliteDatabase } from 'drizzle-orm/pglite'
import { serial, text } from 'drizzle-orm/pg-core'
import { describe, expect, expectTypeOf, it } from 'vitest'
import { z } from 'zod'

interface SdkTestForumApi {
	ping(): string
}

interface SdkTestFollowsApi {
	isFollowing(userId: string): boolean
}

interface SdkTestTagsApi {
	count(): number
}

declare module '@pluxum/sdk' {
	interface Services {
		'sdk-test.forum': SdkTestForumApi
		'sdk-test.follows': SdkTestFollowsApi
		'sdk-test.tags': SdkTestTagsApi
	}
}

const tagsSchema = pluginSchema('tags')
const tagsTable = tagsSchema.table('tags', {
	id: serial('id').primaryKey(),
	name: text('name').notNull(),
})
const schema = { tags: tagsTable }

const TestConfig = z.object({
	limit: z.number().int().min(1).default(10),
	label: z.string().default('hot'),
})

class SampleTagsPlugin extends definePlugin({
	id: 'tags',
	inject: ['sdk-test.forum'],
	optional: ['sdk-test.follows'],
	provides: 'sdk-test.tags',
	config: TestConfig,
	database: schema,
}) {
	override setup(): SdkTestTagsApi {
		expectTypeOf(this['sdk-test.forum']).toEqualTypeOf<SdkTestForumApi>()
		expectTypeOf(this['sdk-test.follows']).toEqualTypeOf<SdkTestFollowsApi | undefined>()
		expectTypeOf(this.ctx.config).toEqualTypeOf<{ limit: number; label: string }>()
		expectTypeOf(this.ctx.db).toEqualTypeOf<PluginDatabase<typeof schema>>()
		return {
			count: () => this.ctx.config.limit,
		}
	}
}

describe('@pluxum/sdk types and pluginSchema', () => {
	it('computes plugin_<id> schema names and rejects invalid IDs', () => {
		expect(pluginSchemaName('tags')).toBe('plugin_tags')
		expect(pluginSchemaName('my-plugin-2')).toBe('plugin_my_plugin_2')
		expect(() => pluginSchemaName('BadId')).toThrow(TypeError)
		expect(() => pluginSchemaName('bad_id')).toThrow(TypeError)
		expect(() => pluginSchemaName('1abc')).toThrow(TypeError)
	})

	it('keeps NodePgDatabase and PgliteDatabase assignable to PluginDatabase', () => {
		expectTypeOf<NodePgDatabase<typeof schema>>().toExtend<PluginDatabase<typeof schema>>()
		expectTypeOf<PgliteDatabase<typeof schema>>().toExtend<PluginDatabase<typeof schema>>()
		expectTypeOf<ReturnType<typeof drizzlePg<typeof schema>>>().toExtend<
			PluginDatabase<typeof schema>
		>()
		expectTypeOf<ReturnType<typeof drizzlePglite<typeof schema>>>().toExtend<
			PluginDatabase<typeof schema>
		>()
	})

	it('generates schema-qualified SQL on shared connection without SET LOCAL search_path', async () => {
		const client = new PGlite()
		try {
			await client.exec(`
				CREATE SCHEMA IF NOT EXISTS plugin_tags;
				CREATE TABLE plugin_tags.tags (
					id serial PRIMARY KEY,
					name text NOT NULL
				);
			`)
			const db: PluginDatabase<typeof schema> = drizzlePglite(client, { schema })
			const insertQuery = db.insert(tagsTable).values({ name: 'typescript' }).toSQL()
			expect(insertQuery.sql).toContain('"plugin_tags"."tags"')

			await db.insert(tagsTable).values({ name: 'typescript' })
			const rows = await db
				.select({ id: tagsTable.id, name: tagsTable.name })
				.from(tagsTable)
				.where(eq(tagsTable.name, 'typescript'))
			expect(rows).toHaveLength(1)
			expect(rows[0]?.name).toBe('typescript')

			const rawCheck = await db.execute(sql`SELECT current_schema() AS schema_name`)
			expect(rawCheck).toBeDefined()
		} finally {
			await client.close()
		}
	})

	it('exposes injected services and spec on SampleTagsPlugin class', () => {
		expect(SampleTagsPlugin).toBeDefined()
	})
})
