import { resolve } from 'node:path'

/**
 * The SQL of one of this package's plugins, in `migrations/<dir>`. `src/` and `dist/` sit at the
 * same depth, so one path serves both.
 */
export function migrationsDir(dir: string): string {
	return resolve(import.meta.dirname, '../migrations', dir)
}
