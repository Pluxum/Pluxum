import { resolve } from 'node:path'

/**
 * The folder of one merged plugin's SQL migrations (`migrations/<name>`). `src/` and `dist/` sit at
 * the same depth, so this file resolves the same way from source and from the bundled build; call
 * it from here and not from a nested folder.
 */
export function migrationsDirOf(name: string): string {
	return resolve(import.meta.dirname, '../migrations', name)
}
