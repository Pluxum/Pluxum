import type { PluginHttp } from '@pluxum/sdk'
import { z } from 'zod'

export const OSV_URL = 'https://api.osv.dev/v1/query'

export interface Vulnerability {
	readonly id: string
	readonly summary: string
	/** Listed by OSV as malware, not as a bug. */
	readonly malicious: boolean
}

const Answer = z.object({
	vulns: z.array(z.object({ id: z.string(), summary: z.string().optional() })).default([]),
})

/** What OSV knows about one npm version. Rejects when it does not answer. */
export async function findVulnerabilities(
	fetch: PluginHttp['fetch'],
	name: string,
	version: string,
): Promise<Vulnerability[]> {
	const response = await fetch(OSV_URL, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ package: { ecosystem: 'npm', name }, version }),
	})
	if (!response.ok) throw new Error(`OSV answered ${response.status}`)
	return Answer.parse(await response.json()).vulns.map(({ id, summary }) => ({
		id,
		summary: summary ?? '',
		malicious: id.startsWith('MAL-'),
	}))
}
