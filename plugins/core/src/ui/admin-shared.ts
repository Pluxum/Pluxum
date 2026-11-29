import type { AdminResult } from '../workbench.ts'
import type { adminScope } from './admin.scope.ts'

export type Host = ReturnType<typeof adminScope.useWorkbench>['host']

/** Reports a change's outcome; true when it went through. */
export function report(host: Host, result: AdminResult, success: string): boolean {
	if (result.ok) {
		host.notify({ message: success, tone: 'success' })
		return true
	}
	host.notify({ message: result.message, tone: 'error' })
	return false
}

export function failure(host: Host, error: unknown) {
	host.notify({ message: error instanceof Error ? error.message : String(error), tone: 'error' })
}

/** `datetime-local` input text as an ISO time; null for empty or unreadable. */
export function isoOf(local: string): string | null {
	if (local.trim() === '') return null
	const time = new Date(local).getTime()
	return Number.isFinite(time) ? new Date(time).toISOString() : null
}

export function formatTime(iso: string | null): string {
	return iso === null ? '永久' : new Date(iso).toLocaleString('zh-CN')
}
