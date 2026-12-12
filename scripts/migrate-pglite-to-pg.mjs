import { createRequire } from 'node:module'
import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const repoRoot = resolve(import.meta.dirname, '..')
const requireFromRuntime = createRequire(resolve(repoRoot, 'packages/runtime/package.json'))

const DEFAULT_SOURCE = resolve(repoRoot, 'host/web/.pluxel/database')

function quoteIdent(ident) {
	return `"${String(ident).replaceAll('"', '""')}"`
}

function quoteLiteral(value) {
	return `'${String(value).replaceAll("'", "''")}'`
}

function runSequential(items, fn) {
	return items.reduce((chain, item, index) => chain.then(() => fn(item, index)), Promise.resolve())
}

/**
 * Splits PostgreSQL dump SQL into executable top-level statements while
 * stripping `pg_dump`'s `\restrict` / `\unrestrict` psql guard directives.
 */
function splitPgDumpSql(source) {
	const statements = []
	let current = ''
	let index = 0
	let blockCommentDepth = 0
	let inSingleQuote = false
	let singleQuoteEscapeBackslash = false
	let inDoubleQuote = false
	let dollarTag = null

	const flush = () => {
		const trimmed = current.trim()
		if (trimmed.length > 0) {
			statements.push(trimmed)
		}
		current = ''
	}

	while (index < source.length) {
		const ch = source[index]
		const next = source[index + 1]

		// Strip line-oriented psql meta-commands at top level before lexing that line.
		if (
			blockCommentDepth === 0 &&
			!inSingleQuote &&
			!inDoubleQuote &&
			dollarTag === null &&
			(index === 0 || source[index - 1] === '\n')
		) {
			if (ch === '\\') {
				const lineEnd = source.indexOf('\n', index)
				const line = (lineEnd === -1 ? source.slice(index) : source.slice(index, lineEnd)).trimEnd()
				if (/^\\(?:restrict|unrestrict)\b/.test(line)) {
					index = lineEnd === -1 ? source.length : lineEnd + 1
					continue
				}
				throw new Error(`Unsupported psql meta-command in pg_dump output: ${line}`)
			}
		}

		if (blockCommentDepth > 0) {
			if (ch === '/' && next === '*') {
				blockCommentDepth++
				current += '/*'
				index += 2
				continue
			}
			if (ch === '*' && next === '/') {
				blockCommentDepth--
				current += '*/'
				index += 2
				continue
			}
			current += ch
			index++
			continue
		}

		if (dollarTag !== null) {
			if (ch === '$' && source.startsWith(dollarTag, index)) {
				current += dollarTag
				index += dollarTag.length
				dollarTag = null
				continue
			}
			current += ch
			index++
			continue
		}

		if (inSingleQuote) {
			if (singleQuoteEscapeBackslash && ch === '\\' && next !== undefined) {
				current += ch + next
				index += 2
				continue
			}
			if (ch === "'" && next === "'") {
				current += "''"
				index += 2
				continue
			}
			if (ch === "'") {
				current += "'"
				index++
				inSingleQuote = false
				singleQuoteEscapeBackslash = false
				continue
			}
			current += ch
			index++
			continue
		}

		if (inDoubleQuote) {
			if (ch === '"' && next === '"') {
				current += '""'
				index += 2
				continue
			}
			if (ch === '"') {
				current += '"'
				index++
				inDoubleQuote = false
				continue
			}
			current += ch
			index++
			continue
		}

		if (ch === '-' && next === '-') {
			const lineEnd = source.indexOf('\n', index)
			if (lineEnd === -1) {
				current += source.slice(index)
				index = source.length
			} else {
				current += source.slice(index, lineEnd + 1)
				index = lineEnd + 1
			}
			continue
		}

		if (ch === '/' && next === '*') {
			blockCommentDepth = 1
			current += '/*'
			index += 2
			continue
		}

		if ((ch === 'E' || ch === 'e') && next === "'") {
			const prev = index > 0 ? source[index - 1] : ''
			if (!/[A-Za-z0-9_$]/.test(prev)) {
				inSingleQuote = true
				singleQuoteEscapeBackslash = true
				current += `${ch}'`
				index += 2
				continue
			}
		}

		if (ch === "'") {
			inSingleQuote = true
			singleQuoteEscapeBackslash = false
			current += "'"
			index++
			continue
		}

		if (ch === '"') {
			inDoubleQuote = true
			current += '"'
			index++
			continue
		}

		if (ch === '$') {
			const tagMatch = source.slice(index).match(/^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/)
			if (tagMatch) {
				dollarTag = tagMatch[0]
				current += dollarTag
				index += dollarTag.length
				continue
			}
		}

		if (ch === ';') {
			current += ';'
			flush()
			index++
			continue
		}

		current += ch
		index++
	}

	flush()
	return statements
}

async function queryRows(client, sql) {
	const result = await client.query(sql)
	return result.rows
}

async function inspectCluster(client) {
	const versionRows = await queryRows(client, 'SELECT version() AS version')
	const schemaRows = await queryRows(
		client,
		`SELECT nspname FROM pg_namespace
		 WHERE nspname NOT LIKE 'pg_%' AND nspname <> 'information_schema'
		 ORDER BY nspname`,
	)
	const roleRows = await queryRows(
		client,
		`SELECT rolname FROM pg_roles WHERE rolname LIKE 'pluxel_%' ORDER BY rolname`,
	)
	const tableRows = await queryRows(
		client,
		`SELECT table_schema, table_name FROM information_schema.tables
		 WHERE table_type = 'BASE TABLE'
		   AND table_schema NOT LIKE 'pg_%'
		   AND table_schema <> 'information_schema'
		 ORDER BY table_schema, table_name`,
	)

	const tableCounts = new Map()
	await runSequential(tableRows, async (row) => {
		const fqName = `${quoteIdent(row.table_schema)}.${quoteIdent(row.table_name)}`
		const countResult = await queryRows(client, `SELECT count(*)::bigint AS count FROM ${fqName}`)
		tableCounts.set(`${row.table_schema}.${row.table_name}`, Number(countResult[0]?.count ?? 0))
	})

	const hasSystemInstances = tableCounts.has('pluxel_system.database_instances')
	const instances = hasSystemInstances
		? await queryRows(
				client,
				`SELECT instance_id, owner_id, lineage, physical_schema, physical_role, state
				 FROM pluxel_system.database_instances
				 ORDER BY owner_id, physical_schema`,
			)
		: []

	return {
		version: String(versionRows[0]?.version ?? ''),
		schemas: schemaRows.map((row) => String(row.nspname)),
		roles: roleRows.map((row) => String(row.rolname)),
		tableCounts,
		instances,
	}
}

function assertParity(sourceState, targetState) {
	const missingSchemas = sourceState.schemas.filter(
		(schema) => !targetState.schemas.includes(schema),
	)
	if (missingSchemas.length > 0) {
		throw new Error(`Target missing schema(s): ${missingSchemas.join(', ')}`)
	}

	const countDiffs = []
	for (const [tableKey, sourceCount] of sourceState.tableCounts.entries()) {
		const targetCount = targetState.tableCounts.get(tableKey)
		if (targetCount === undefined) {
			countDiffs.push(`${tableKey}: missing on target (source had ${sourceCount})`)
		} else if (targetCount !== sourceCount) {
			countDiffs.push(`${tableKey}: source=${sourceCount}, target=${targetCount}`)
		}
	}
	for (const [tableKey, targetCount] of targetState.tableCounts.entries()) {
		if (!sourceState.tableCounts.has(tableKey)) {
			countDiffs.push(`${tableKey}: unexpected table on target (count=${targetCount})`)
		}
	}
	if (countDiffs.length > 0) {
		throw new Error(
			`Row count mismatch between PGlite and PostgreSQL:\n- ${countDiffs.join('\n- ')}`,
		)
	}

	if (sourceState.instances.length !== targetState.instances.length) {
		throw new Error(
			`pluxel_system.database_instances count mismatch: source=${sourceState.instances.length}, target=${targetState.instances.length}`,
		)
	}
}

async function verifyTargetRuntimeBehavior(pgClient, targetState) {
	// Verify every active physical role can execute queries scoped to its own schema.
	const activeInstances = targetState.instances.filter((instance) => instance.state === 'active')
	await runSequential(activeInstances, async (instance) => {
		await pgClient.query('BEGIN')
		try {
			await pgClient.query(`SET LOCAL ROLE ${quoteIdent(instance.physical_role)}`)
			await pgClient.query(
				`SELECT set_config('search_path', ${quoteLiteral(`${quoteIdent(instance.physical_schema)}, pg_catalog`)}, true)`,
			)
			const res = await pgClient.query(
				`SELECT count(*)::int AS table_count FROM information_schema.tables WHERE table_schema = $1`,
				[instance.physical_schema],
			)
			if (Number(res.rows[0]?.table_count ?? 0) === 0 && instance.owner_id !== 'root') {
				throw new Error(
					`Active schema ${instance.physical_schema} (${instance.owner_id}) appears empty under role ${instance.physical_role}`,
				)
			}
			await pgClient.query('ROLLBACK')
		} catch (error) {
			await pgClient.query('ROLLBACK').catch(() => {})
			throw new Error(
				`Role verification failed for ${instance.owner_id} (${instance.physical_role}): ${error instanceof Error ? error.message : String(error)}`,
				{ cause: error },
			)
		}
	})

	// Verify active search_documents table, GIN index, and plainto_tsquery('simple', ...) search.
	const searchRows = await queryRows(
		pgClient,
		`SELECT d.physical_schema, d.physical_role
		 FROM pluxel_system.database_instances d
		 JOIN information_schema.tables t
		   ON t.table_schema = d.physical_schema AND t.table_name = 'search_documents'
		 WHERE d.state = 'active'`,
	)
	if (searchRows.length === 0) {
		return { searchChecked: false, searchSchema: null, searchRows: 0, searchHits: 0 }
	}
	const searchSchema = String(searchRows[0].physical_schema)
	const idxRows = await queryRows(
		pgClient,
		`SELECT indexdef FROM pg_indexes
		 WHERE schemaname = ${quoteLiteral(searchSchema)}
		   AND tablename = 'search_documents'
		   AND indexname = 'search_documents_vector_idx'`,
	)
	if (idxRows.length === 0 || !String(idxRows[0].indexdef).includes('USING gin')) {
		throw new Error(
			`Missing GIN index search_documents_vector_idx on ${searchSchema}.search_documents`,
		)
	}

	const fqSearch = `${quoteIdent(searchSchema)}.search_documents`
	const docCountRes = await queryRows(pgClient, `SELECT count(*)::int AS total FROM ${fqSearch}`)
	const totalDocs = Number(docCountRes[0]?.total ?? 0)
	let searchHits = 0
	let sampleToken = null
	if (totalDocs > 0) {
		const sampleRes = await queryRows(
			pgClient,
			`SELECT title_tokens, body_tokens FROM ${fqSearch}
			 WHERE length(trim(title_tokens)) > 0 OR length(trim(body_tokens)) > 0
			 LIMIT 1`,
		)
		const rawTokens = `${sampleRes[0]?.title_tokens ?? ''} ${sampleRes[0]?.body_tokens ?? ''}`
		sampleToken =
			rawTokens
				.split(/\s+/)
				.map((token) => token.trim())
				.find((token) => token.length > 0) ?? null
		if (sampleToken) {
			const hitRes = await pgClient.query(
				`SELECT count(*)::int AS hits FROM ${fqSearch}
				 WHERE search_vector @@ plainto_tsquery('simple', $1)`,
				[sampleToken],
			)
			searchHits = Number(hitRes.rows[0]?.hits ?? 0)
			if (searchHits < 1) {
				throw new Error(
					`Full-text search smoke query returned 0 hits for existing token "${sampleToken}" in ${fqSearch}`,
				)
			}
		}
	}

	return {
		searchChecked: true,
		searchSchema,
		searchRows: totalDocs,
		sampleToken,
		searchHits,
	}
}

async function main() {
	const { values } = parseArgs({
		options: {
			source: { type: 'string', default: DEFAULT_SOURCE },
			target: { type: 'string' },
			'clean-target': { type: 'boolean', default: false },
			'verify-only': { type: 'boolean', default: false },
			'dump-out': { type: 'string' },
		},
	})

	if (!values.target) {
		throw new Error('Missing required flag --target <postgresUrl>')
	}

	const [pgliteMod, pgliteToolsMod, pgModule] = await Promise.all([
		import(pathToFileURL(requireFromRuntime.resolve('@electric-sql/pglite')).href),
		import(pathToFileURL(requireFromRuntime.resolve('@electric-sql/pglite-tools/pg_dump')).href),
		import(pathToFileURL(requireFromRuntime.resolve('pg')).href),
	])
	const PGlite = pgliteMod.PGlite ?? pgliteMod.default?.PGlite
	const pgDump = pgliteToolsMod.pgDump ?? pgliteToolsMod.default?.pgDump
	const PgClient = pgModule.default?.Client ?? pgModule.Client

	const pglite = new PGlite(resolve(values.source))
	const targetClient = new PgClient({ connectionString: values.target })

	try {
		await pglite.waitReady
		await targetClient.connect()

		const sourceState = await inspectCluster(pglite)
		console.info(
			`[source] ${sourceState.version}\n[source] schemas=${sourceState.schemas.length} tables=${sourceState.tableCounts.size} active_instances=${sourceState.instances.filter((i) => i.state === 'active').length}`,
		)

		if (!values['verify-only']) {
			const beforeTarget = await inspectCluster(targetClient)
			if (beforeTarget.tableCounts.size > 0 || beforeTarget.schemas.some((s) => s !== 'public')) {
				if (!values['clean-target']) {
					throw new Error(
						`Target database is not empty (schemas: ${beforeTarget.schemas.join(', ')}, tables: ${beforeTarget.tableCounts.size}). Pass --clean-target to reset user schemas first.`,
					)
				}
				const nonPublicSchemas = beforeTarget.schemas.filter((schema) => schema !== 'public')
				await runSequential(nonPublicSchemas, (schema) =>
					targetClient.query(`DROP SCHEMA IF EXISTS ${quoteIdent(schema)} CASCADE`),
				)
				await targetClient.query('DROP SCHEMA IF EXISTS public CASCADE')
				await targetClient.query('CREATE SCHEMA public')
			}

			const dumpFile = await pgDump({
				pg: pglite,
				args: ['--no-owner', '--no-privileges'],
			})
			const dumpSql = await dumpFile.text()
			if (values['dump-out']) {
				await writeFile(resolve(values['dump-out']), dumpSql, 'utf8')
			}

			const rolesToEnsure = new Set([
				...sourceState.roles,
				...sourceState.instances.map((instance) => String(instance.physical_role)),
			])
			await runSequential([...rolesToEnsure], async (roleName) => {
				await targetClient.query(`
					DO $$
					BEGIN
						IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${quoteLiteral(roleName)}) THEN
							CREATE ROLE ${quoteIdent(roleName)} NOLOGIN;
						END IF;
					END
					$$;
				`)
				await targetClient.query(`GRANT ${quoteIdent(roleName)} TO CURRENT_USER`)
			})

			const statements = splitPgDumpSql(dumpSql)
			console.info(
				`[migrate] Restoring ${statements.length} SQL statements (${(Buffer.byteLength(dumpSql) / 1024).toFixed(1)} KiB) into target PG 19...`,
			)
			await runSequential(statements, async (statement, idx) => {
				try {
					await targetClient.query(statement)
				} catch (error) {
					const preview = statement.slice(0, 240).replaceAll(/\s+/g, ' ')
					throw new Error(
						`Failed executing statement #${idx + 1}: ${preview}\n${error instanceof Error ? error.message : String(error)}`,
						{ cause: error },
					)
				}
			})

			// Re-apply Pluxel owner schema & table grants matching Coordinator invariants.
			await runSequential(sourceState.instances, async (instance) => {
				const schemaId = quoteIdent(instance.physical_schema)
				const roleId = quoteIdent(instance.physical_role)
				await targetClient.query(`REVOKE ALL ON SCHEMA ${schemaId} FROM PUBLIC`)
				if (instance.state === 'active') {
					await targetClient.query(`GRANT USAGE ON SCHEMA ${schemaId} TO ${roleId}`)
					await targetClient.query(
						`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${schemaId} TO ${roleId}`,
					)
					await targetClient.query(
						`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${schemaId} TO ${roleId}`,
					)
				} else {
					await targetClient.query(`REVOKE ALL ON SCHEMA ${schemaId} FROM ${roleId}`)
				}
			})

			await targetClient.query('ANALYZE')
		}

		const targetState = await inspectCluster(targetClient)
		assertParity(sourceState, targetState)
		const runtimeCheck = await verifyTargetRuntimeBehavior(targetClient, targetState)
		console.info(`[target] ${targetState.version}`)
		console.info(
			`[verify] 100% parity passed across ${targetState.schemas.length} schemas and ${targetState.tableCounts.size} tables (${targetState.instances.length} instances)`,
		)
		console.info(`[verify] search=${JSON.stringify(runtimeCheck)}`)
	} finally {
		await Promise.allSettled([targetClient.end(), pglite.close()])
	}
}

await main()
