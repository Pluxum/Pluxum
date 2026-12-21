import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_PLUGIN_ARCHIVE_LIMITS, unpackPluginArchive } from '../src/installer/archive.ts'
import {
	createNpmRegistryClient,
	type NpmPluginRelease,
	type NpmRegistryClient,
} from '../src/installer/npm-registry.ts'
import { verifyNpmProvenance } from '../src/installer/provenance.ts'
import {
	packTar,
	packTgz,
	sha512Sri,
	startFakeNpmRegistry,
	type FakeNpmRegistry,
	type TarEntry,
} from './helpers/npm-fixture.ts'

describe('unpackPluginArchive', () => {
	let base: string
	let dest: string
	beforeEach(async () => {
		base = await mkdtemp(resolve(tmpdir(), 'pluxum-archive-'))
		dest = resolve(base, 'out')
	})
	afterEach(() => rm(base, { recursive: true, force: true }))

	it('writes regular files without their package directory or archived permissions', async () => {
		await unpackPluginArchive(
			packTgz([
				{ path: 'package/', type: '5' },
				{ path: 'package/package.json', content: '{}', mode: 0o000 },
				{ path: 'package/dist/server.mjs', content: 'export {}', mode: 0o4777 },
				{ path: 'package/empty.txt' },
			]),
			dest,
		)
		expect((await readdir(dest, { recursive: true })).toSorted()).toEqual([
			'dist',
			'dist/server.mjs',
			'empty.txt',
			'package.json',
		])
		expect(await readFile(resolve(dest, 'dist/server.mjs'), 'utf8')).toBe('export {}')
		expect((await stat(resolve(dest, 'package.json'))).mode & 0o7777).toBe(0o644)
		expect((await stat(resolve(dest, 'dist/server.mjs'))).mode & 0o7777).toBe(0o644)
	})

	const ok: TarEntry = { path: 'package/package.json', content: '{}' }
	const refused: ReadonlyArray<readonly [string, readonly TarEntry[]]> = [
		['a symlink', [ok, { path: 'package/a', type: '2', linkpath: '/etc/passwd' }]],
		['a hardlink', [ok, { path: 'package/a', type: '1', linkpath: 'package/package.json' }]],
		['a device', [ok, { path: 'package/a', type: '3' }]],
		['a FIFO', [ok, { path: 'package/a', type: '6' }]],
		['a parent traversal', [ok, { path: 'package/../../evil', content: 'x' }]],
		['an absolute path', [ok, { path: '/etc/evil', content: 'x' }]],
		['a backslash', [ok, { path: 'package/..\\evil', content: 'x' }]],
		['a file at the top level', [ok, { path: 'evil', content: 'x' }]],
		['a native addon', [ok, { path: 'package/dist/addon.NODE', content: 'x' }]],
		['a repeated file', [ok, ok]],
		['names that differ by case', [ok, { path: 'package/Package.json', content: '{}' }]],
		['a repeated file under another root', [ok, { path: 'other/package.json', content: '{}' }]],
		[
			'a file used as a directory',
			[
				{ path: 'package/a', content: 'x' },
				{ path: 'package/a/b', content: 'x' },
			],
		],
		[
			'a directory used as a file',
			[
				{ path: 'package/a/b', content: 'x' },
				{ path: 'package/a', content: 'x' },
			],
		],
	]
	it.each(refused)('refuses %s and writes nothing', async (_name, entries) => {
		await expect(unpackPluginArchive(packTgz(entries), dest)).rejects.toMatchObject({
			code: 'ARCHIVE_REJECTED',
		})
		expect(await readdir(base)).toEqual([])
	})

	it('refuses damaged archives', async () => {
		const tar = packTar([{ path: 'package/a', content: 'x'.repeat(2000) }])
		for (const archive of [
			Buffer.from('not gzip'),
			gzipSync(Buffer.from('not tar')),
			gzipSync(tar.subarray(0, 1024)),
			gzipSync(tar).subarray(0, 60),
		]) {
			// oxlint-disable-next-line no-await-in-loop -- independent small cases
			await expect(unpackPluginArchive(archive, dest)).rejects.toMatchObject({
				code: 'ARCHIVE_REJECTED',
			})
		}
		expect(await readdir(base)).toEqual([])
	})

	it('stops at the size and file limits', async () => {
		const limits = { ...DEFAULT_PLUGIN_ARCHIVE_LIMITS, maxUnpackedBytes: 64 * 1024, maxFiles: 2 }
		const bomb = packTgz([{ path: 'package/zeros', content: Buffer.alloc(1024 * 1024) }])
		expect(bomb.length).toBeLessThan(8 * 1024)
		await expect(unpackPluginArchive(bomb, dest, limits)).rejects.toMatchObject({
			code: 'ARCHIVE_TOO_LARGE',
		})
		const many = packTgz(['a', 'b', 'c'].map((name) => ({ path: `package/${name}` })))
		await expect(unpackPluginArchive(many, dest, limits)).rejects.toMatchObject({
			code: 'ARCHIVE_TOO_LARGE',
		})
		expect(await readdir(base)).toEqual([])
	})
})

describe('createNpmRegistryClient', () => {
	let registry: FakeNpmRegistry
	let client: NpmRegistryClient
	const tarball = packTgz([{ path: 'package/package.json', content: '{}' }])
	beforeAll(async () => {
		registry = await startFakeNpmRegistry()
		client = createNpmRegistryClient({ registry: registry.url })
		registry.publish('@acme/hello', '1.0.0', tarball)
		registry.publish('@acme/hello', '1.1.0', tarball)
	})
	afterAll(() => registry.close())

	it('resolves tags and exact versions of scoped packages and downloads the tarball', async () => {
		const latest = await client.resolve('@acme/hello')
		expect(latest).toMatchObject({
			version: '1.1.0',
			integrity: sha512Sri(tarball),
			publishedAt: '2026-01-01T00:00:00.000Z',
			publisher: 'alice',
			hasProvenance: false,
		})
		expect((await client.resolve('@acme/hello', '1.0.0')).version).toBe('1.0.0')
		expect(Buffer.from(await client.download(latest, 1024 * 1024)).equals(tarball)).toBe(true)
		await expect(client.download(latest, 10)).rejects.toMatchObject({ code: 'ARCHIVE_TOO_LARGE' })
	})

	it('refuses anything but a package name with an exact version or tag', async () => {
		for (const name of ['', '../etc', 'Upper', '@acme', 'a/b', 'https://evil.example/x', 'a b']) {
			// oxlint-disable-next-line no-await-in-loop -- independent small cases
			await expect(client.resolve(name)).rejects.toMatchObject({ code: 'INVALID_PACKAGE_SPEC' })
		}
		for (const version of ['^1.0.0', '1.x', 'file:../x', '']) {
			// oxlint-disable-next-line no-await-in-loop -- independent small cases
			await expect(client.resolve('@acme/hello', version)).rejects.toMatchObject({
				code: 'INVALID_PACKAGE_SPEC',
			})
		}
	})

	it('reports missing packages, versions, and an unreachable registry apart', async () => {
		await expect(client.resolve('missing')).rejects.toMatchObject({ code: 'PACKAGE_NOT_FOUND' })
		await expect(client.resolve('@acme/hello', '9.9.9')).rejects.toMatchObject({
			code: 'PACKAGE_NOT_FOUND',
		})
		await expect(client.resolve('@acme/hello', 'constructor')).rejects.toMatchObject({
			code: 'PACKAGE_NOT_FOUND',
		})
		const offline = createNpmRegistryClient({ registry: 'http://127.0.0.1:1/' })
		await expect(offline.resolve('hello')).rejects.toMatchObject({ code: 'REGISTRY_UNAVAILABLE' })
	})

	it('refuses releases without a hash or with a tarball on another host', async () => {
		registry.publish('no-hash', '1.0.0', tarball, { integrity: null })
		await expect(client.resolve('no-hash')).rejects.toMatchObject({ code: 'INTEGRITY_MISMATCH' })
		registry.publish('elsewhere', '1.0.0', tarball, { tarballUrl: 'http://127.0.0.1:1/x.tgz' })
		await expect(client.resolve('elsewhere')).rejects.toMatchObject({
			code: 'REGISTRY_UNAVAILABLE',
		})
	})
})

describe('verifyNpmProvenance', () => {
	const tarball = Buffer.from('tarball')
	const release: NpmPluginRelease = {
		name: '@acme/hello',
		version: '1.0.0',
		tarballUrl: '',
		integrity: sha512Sri(tarball),
		publishedAt: null,
		publisher: undefined,
		deprecated: undefined,
		hasProvenance: true,
	}
	const predicateType = 'https://slsa.dev/provenance/v1'
	const identity = {
		issuer: 'https://token.actions.githubusercontent.com',
		subject: 'https://github.com/acme/hello/.github/workflows/release.yml@refs/heads/main',
	}
	const verify = async () => identity
	const attestation = (name: string, sha512: string) => ({
		predicateType,
		bundle: {
			verificationMaterial: { tlogEntries: [{ logIndex: '42' }] },
			dsseEnvelope: {
				payload: Buffer.from(
					JSON.stringify({ predicateType, subject: [{ name, digest: { sha512 } }] }),
				).toString('base64'),
			},
		},
	})
	const digest = Buffer.from(release.integrity.slice('sha512-'.length), 'base64').toString('hex')
	const valid = attestation('pkg:npm/%40acme/hello@1.0.0', digest)

	it('returns the build identity of a matching attestation', async () => {
		expect(await verifyNpmProvenance(release, [valid], verify)).toEqual({
			verified: true,
			...identity,
			transparencyLogUrl: 'https://search.sigstore.dev/?logIndex=42',
		})
	})

	it('refuses attestations for other packages or content, bare keys, and missing ones', async () => {
		const invalid = { code: 'PROVENANCE_INVALID' }
		const otherName = attestation('pkg:npm/%40acme/other@1.0.0', digest)
		await expect(verifyNpmProvenance(release, [otherName], verify)).rejects.toMatchObject(invalid)
		const otherContent = attestation('pkg:npm/%40acme/hello@1.0.0', '00'.repeat(64))
		await expect(verifyNpmProvenance(release, [otherContent], verify)).rejects.toMatchObject(
			invalid,
		)
		await expect(verifyNpmProvenance(release, [valid], async () => ({}))).rejects.toMatchObject(
			invalid,
		)
		await expect(verifyNpmProvenance(release, [], verify)).rejects.toMatchObject(invalid)
	})
})
