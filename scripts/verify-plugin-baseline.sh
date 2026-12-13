#!/usr/bin/env bash
# Checks that a plugin's new migrations/ build exactly the tables its old drizzle/ migrations built,
# and the ones production has. See docs/plugin-migration.md.
#
#   scripts/verify-plugin-baseline.sh <plugin id>     e.g. posts
#
# Writes only to two throwaway databases; production is read with `pg_dump --schema-only`.
set -euo pipefail

ID=${1:?usage: scripts/verify-plugin-baseline.sh <plugin id>}
ROOT=$(cd "$(dirname "$0")/.." && pwd)
PLUGIN=$ROOT/plugins/$ID
SCHEMA=plugin_${ID//-/_}
CONTAINER=${PG_CONTAINER:-pluxum-postgres}
PORT=${PG_PORT:-5433}
LIVE_DB=${LIVE_DB:-pluxum}

pg() { docker exec -i "$CONTAINER" "$@"; }
PG_USER=$(pg printenv POSTGRES_USER)
PG_PASSWORD=$(pg printenv POSTGRES_PASSWORD)

# Unique names: several migrations may be verified at once on the same server.
OLD_DB=verify_${ID//-/_}_old_$$
NEW_DB=verify_${ID//-/_}_new_$$
OUT=$(mktemp -d)
trap 'for db in $OLD_DB $NEW_DB; do pg dropdb -U "$PG_USER" --if-exists "$db"; done; rm -rf "$OUT"' EXIT
for db in $OLD_DB $NEW_DB; do pg createdb -U "$PG_USER" "$db"; done

# Old: the unqualified drizzle SQL, in order, inside a schema with the new name.
{
	echo "CREATE SCHEMA $SCHEMA; SET search_path TO $SCHEMA;"
	for file in "$PLUGIN"/drizzle/*.sql; do
		sed 's/--> statement-breakpoint//g' "$file"
		echo
	done
} | pg psql -U "$PG_USER" -d "$OLD_DB" -v ON_ERROR_STOP=1 -q

# New: the runtime's own migration runner, twice to prove the second run applies nothing.
(
	cd "$PLUGIN"
	DATABASE_URL="postgres://$PG_USER:$PG_PASSWORD@127.0.0.1:$PORT/$NEW_DB" PLUGIN_ID=$ID \
		node --conditions=development --input-type=module --eval "
			import { createPgRuntimeDatabase, runPluginMigrations } from '@pluxum/runtime'
			const db = createPgRuntimeDatabase(process.env.DATABASE_URL)
			const run = () => runPluginMigrations(db, process.env.PLUGIN_ID, process.cwd() + '/migrations')
			console.log('applied', await run())
			console.log('re-run', await run())
			await db.close()
		"
)

# Structure only, without pg_dump noise and what Pluxel adds at runtime (outbox triggers, grants).
dump() {
	pg pg_dump -U "$PG_USER" -d "$1" --schema-only --no-owner -n "$2" |
		grep -vE '^(--|\\|SET |SELECT pg_catalog|CREATE TRIGGER pluxel_|GRANT |$)' |
		sed "s/\b$2\b/$SCHEMA/g"
}
dump "$OLD_DB" "$SCHEMA" >"$OUT/old.sql"
dump "$NEW_DB" "$SCHEMA" >"$OUT/new.sql"

status=0
echo "== old drizzle/ vs new migrations/"
diff "$OUT/old.sql" "$OUT/new.sql" && echo identical || status=1

LIVE=$(pg psql -U "$PG_USER" -d "$LIVE_DB" -Atc "select physical_schema from pluxel_system.database_instances where owner_id like 'package:@pluxum/$ID::%' and state = 'active'")
echo "== production vs new migrations/"
if [[ -z $LIVE ]]; then
	echo "skipped: production has no active database for @pluxum/$ID"
else
	dump "$LIVE_DB" "$LIVE" >"$OUT/live.sql"
	diff "$OUT/live.sql" "$OUT/new.sql" && echo identical || status=1
fi
exit $status
