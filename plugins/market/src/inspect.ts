import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import {
	buildPluginInstallReview,
	DEFAULT_PLUGIN_ARCHIVE_LIMITS,
	PluginInstallError,
	unpackPluginArchive,
	verifyIntegrityDigest,
	verifyNpmProvenance,
	type NpmRegistryClient,
	type SigstoreVerify,
} from '@pluxum/runtime'
import semver from 'semver'

import type { Capabilities, Finding } from './contract.ts'
import type { versions } from './database.ts'
import { NO_README, readReadme, type PackageReadme } from './readme.ts'

type VersionRow = typeof versions.$inferSelect
export type NewVersion = typeof versions.$inferInsert

/** Codes that say "ask again later", not "this package is bad". */
const TRANSIENT: ReadonlySet<string> = new Set(['REGISTRY_UNAVAILABLE', 'PROVENANCE_UNAVAILABLE'])

export interface Inspection {
	readonly pluginId: string | null
	readonly row: NewVersion
	/** Set when nobody may list this version. */
	readonly refusal: Finding | null
	readonly destructiveSql: boolean
	readonly readme: PackageReadme
}

async function readPackageJson(dir: string) {
	const parsed: unknown = JSON.parse(await readFile(resolve(dir, 'package.json'), 'utf8'))
	const field = (name: string): unknown =>
		typeof parsed === 'object' && parsed !== null ? Reflect.get(parsed, name) : undefined
	const description = field('description')
	return {
		description: typeof description === 'string' ? description.slice(0, 500) : '',
		repository: field('repository'),
	}
}

/**
 * Downloads one version and reads what it says about itself, without running any of it. Rejects
 * only when npm or sigstore cannot be reached; a package with something wrong is a refusal.
 */
export async function inspectVersion(
	registry: NpmRegistryClient,
	verify: SigstoreVerify,
	name: string,
	wanted?: string,
): Promise<Inspection> {
	const release = await registry.resolve(name, wanted)
	const { version, integrity } = release
	const row: NewVersion = {
		package: name,
		version,
		integrity,
		status: 'refused',
		publisher: release.publisher ?? null,
		publishedAt: release.publishedAt === null ? null : new Date(release.publishedAt),
		deprecated: release.deprecated ?? null,
	}
	const refuse = (refusal: Finding, facts: Partial<NewVersion> = {}): Inspection => ({
		pluginId: null,
		row: { ...row, ...facts },
		refusal,
		destructiveSql: false,
		readme: NO_README,
	})
	if (!release.hasProvenance) return refuse({ code: 'no-provenance' })

	let dir: string | undefined
	try {
		const { repository } = await verifyNpmProvenance(
			release,
			await registry.attestations(release),
			verify,
		)
		if (!repository?.id || !repository.ownerId) return refuse({ code: 'no-provenance' })
		const archive = await registry.download(release, DEFAULT_PLUGIN_ARCHIVE_LIMITS.maxArchiveBytes)
		if (!verifyIntegrityDigest(archive, integrity)) {
			return refuse({ code: 'invalid-package', detail: 'integrity' })
		}
		dir = await mkdtemp(resolve(tmpdir(), 'pluxum-market-'))
		const root = resolve(dir, 'package')
		await unpackPluginArchive(archive, root)
		const review = await buildPluginInstallReview(root)
		const { description, repository: source } = await readPackageJson(root)
		const facts: Partial<NewVersion> = {
			repositoryUrl: repository.url,
			repositoryId: repository.id,
			ownerId: repository.ownerId,
			title: { ...review.title },
			description,
			category: review.category ?? null,
			engine: review.engine ?? null,
			capabilities: review.capabilities ?? {},
			hasBrowserCode: review.hasBrowserCode,
			totalBytes: review.totalBytes,
		}
		if (review.name !== name || review.version !== version) {
			return refuse({ code: 'invalid-package', detail: `${review.name}@${review.version}` }, facts)
		}
		if (semver.validRange(review.engine ?? null) === null) {
			return refuse({ code: 'invalid-package', detail: 'pluxum.engine' }, facts)
		}
		if (review.symlinkViolations.length > 0) return refuse({ code: 'has-links' }, facts)
		return {
			pluginId: review.id,
			row: { ...row, ...facts },
			refusal: null,
			destructiveSql: review.hasDestructiveSql,
			readme: await readReadme(root, source),
		}
	} catch (error) {
		if (error instanceof PluginInstallError && TRANSIENT.has(error.code)) throw error
		const message = error instanceof Error ? error.message : String(error)
		return refuse({
			code: 'invalid-package',
			detail: (dir ? message.replaceAll(dir, '') : message).slice(0, 500),
		})
	} finally {
		if (dir) await rm(dir, { recursive: true, force: true })
	}
}

const FLAGS = ['database', 'secrets', 'storage'] as const
const LISTS = ['slots', 'pages', 'permissions', 'hooks'] as const

const added = (next: readonly string[] = [], previous: readonly string[] = []) =>
	next.filter((item) => !previous.includes(item))

/** What a version may do that the one before it could not. */
function newAbilities(next: Capabilities, previous: Capabilities): Finding[] {
	return [
		...added(next.network, previous.network).map((detail): Finding => ({
			code: 'new-network',
			detail,
		})),
		...FLAGS.filter((flag) => next[flag] === true && previous[flag] !== true).map(
			(detail): Finding => ({ code: 'new-capability', detail }),
		),
		...LISTS.flatMap((list) =>
			added(next[list], previous[list]).map((item): Finding => ({
				code: 'new-capability',
				detail: `${list}: ${item}`,
			})),
		),
	]
}

/** Why a sound version still has to wait for a person; empty when it can be listed at once. */
export function reasonsToHold(
	{ row, destructiveSql }: Pick<Inspection, 'row' | 'destructiveSql'>,
	home: Readonly<{ repositoryId: string; ownerId: string }>,
	previous: VersionRow | undefined,
): Finding[] {
	const moved = row.repositoryId !== home.repositoryId || row.ownerId !== home.ownerId
	return [
		...(previous ? [] : [{ code: 'first-release' } as const]),
		...(moved
			? [{ code: 'repository-changed', detail: row.repositoryUrl ?? undefined } as const]
			: []),
		...(previous && previous.publisher !== (row.publisher ?? null)
			? [{ code: 'publisher-changed', detail: row.publisher ?? undefined } as const]
			: []),
		...(previous ? newAbilities(row.capabilities ?? {}, previous.capabilities) : []),
		...(previous && row.hasBrowserCode === true && !previous.hasBrowserCode
			? [{ code: 'new-browser-code' } as const]
			: []),
		...(destructiveSql ? [{ code: 'destructive-sql' } as const] : []),
	]
}
