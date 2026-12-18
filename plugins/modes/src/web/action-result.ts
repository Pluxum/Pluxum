import { isRecord } from '@pluxum/domain'

/**
 * Whether a plugin action's answer (`useExtAction(...).data`, untyped across the bridge) said it
 * worked (`true`) or failed (`false`); `undefined` while nothing has come back.
 */
export function actionOk(data: unknown): boolean | undefined {
	return isRecord(data) && typeof data.ok === 'boolean' ? data.ok : undefined
}
