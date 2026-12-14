#!/usr/bin/env node
/**
 * Isolated end-to-end acceptance runner for Pluxum v2 Web (`apps/web`).
 *
 * Spawns the real single-process `apps/web` server on an ephemeral loopback port against:
 * - an isolated temporary database (PGlite in a temp dir for `--mode=dev`, or an ephemeral
 *   Docker `postgres:19.0-alpine` container / explicit `--database-url` for `--mode=prod`),
 * - an isolated ephemeral Valkey container (`valkey/valkey:9.1.2` / explicit `--redis-url`),
 * - an isolated temporary data/storage/keyring directory,
 * - synthetic test accounts and an ephemeral `FORUM_TEST_LOGIN_TOKEN`.
 *
 * Never reads `.env`, never connects to existing databases or Redis instances, and cleans up all
 * temporary directories and ephemeral containers on exit.
 */
import { execFile, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const WORKSPACE_ROOT = resolve(import.meta.dirname, '..')
const WEB_DIR = resolve(WORKSPACE_ROOT, 'apps/web')

const TINY_PNG = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
	'base64',
)

function parseArgs(argv) {
	const options = {
		mode: 'dev',
		databaseUrl: undefined,
		redisUrl: undefined,
		keepTemp: false,
	}
	for (const arg of argv) {
		if (arg === '--mode=dev' || arg === '--mode=prod') {
			options.mode = arg.slice('--mode='.length)
		} else if (arg.startsWith('--database-url=')) {
			options.databaseUrl = arg.slice('--database-url='.length)
		} else if (arg.startsWith('--redis-url=')) {
			options.redisUrl = arg.slice('--redis-url='.length)
		} else if (arg === '--keep-temp') {
			options.keepTemp = true
		} else if (arg === '--help' || arg === '-h') {
			console.log(
				[
					'Usage: node scripts/verify-web-v2-acceptance.mjs [options]',
					'',
					'Options:',
					'  --mode=dev|prod          Server mode (default: dev via react-router dev + temp PGlite)',
					'  --database-url=<url>     Isolated temporary PostgreSQL URL (prod mode; defaults to ephemeral Docker PG19)',
					'  --redis-url=<url>        Isolated temporary Redis/Valkey URL (defaults to ephemeral Docker Valkey)',
					'  --keep-temp              Keep temporary data directory after exit for inspection',
				].join('\n'),
			)
			process.exit(0)
		} else {
			throw new Error(`Unknown argument: ${arg}`)
		}
	}
	return options
}

function assert(condition, message) {
	if (!condition) {
		throw new Error(`Assertion failed: ${message}`)
	}
}

async function getFreePort() {
	return new Promise((resolvePort, rejectPort) => {
		const server = createServer()
		server.unref()
		server.on('error', rejectPort)
		server.listen(0, '127.0.0.1', () => {
			const addr = server.address()
			if (!addr || typeof addr === 'string') {
				server.close()
				rejectPort(new Error('Failed to bind ephemeral port'))
				return
			}
			const { port } = addr
			server.close(() => resolvePort(port))
		})
	})
}

async function stopChildProcess(proc) {
	if (!proc || proc.exitCode !== null || proc.signalCode !== null) return
	proc.kill('SIGTERM')
	const exited = await Promise.race([
		new Promise((resolveExit) => {
			proc.once('exit', () => resolveExit(true))
		}),
		delay(4000).then(() => false),
	])
	if (!exited && proc.exitCode === null) {
		proc.kill('SIGKILL')
	}
}

async function pollUntil(fn, description, timeoutMs, intervalMs) {
	const deadline = Date.now() + timeoutMs
	let lastError
	async function attempt() {
		try {
			const done = await fn()
			if (done) return
		} catch (err) {
			if (err instanceof Error && err.message.startsWith('Server exited early')) {
				throw err
			}
			lastError = err
		}
		if (Date.now() >= deadline) {
			throw new Error(
				`Timed out waiting for ${description} (lastError: ${lastError instanceof Error ? lastError.message : String(lastError ?? 'none')})`,
			)
		}
		await delay(intervalMs)
		return attempt()
	}
	return attempt()
}

async function startDockerValkey(port) {
	const name = `pluxum-accept-valkey-${process.pid}-${port}`
	await execFileAsync('docker', [
		'run',
		'-d',
		'--rm',
		'--name',
		name,
		'-p',
		`127.0.0.1:${port}:6379`,
		'valkey/valkey:9.1.2',
		'valkey-server',
		'--save',
		'',
		'--appendonly',
		'no',
	])
	try {
		await pollUntil(
			async () => {
				const { stdout } = await execFileAsync('docker', ['exec', name, 'valkey-cli', 'ping'])
				return stdout.trim() === 'PONG'
			},
			'ephemeral Valkey container',
			20_000,
			200,
		)
		return name
	} catch (error) {
		await execFileAsync('docker', ['rm', '-f', name]).catch(() => {})
		throw error
	}
}

async function startDockerPostgres(port) {
	const name = `pluxum-accept-pg-${process.pid}-${port}`
	const password = `accept-${randomUUID()}`
	await execFileAsync('docker', [
		'run',
		'-d',
		'--rm',
		'--name',
		name,
		'-e',
		'POSTGRES_USER=pluxum_accept',
		'-e',
		`POSTGRES_PASSWORD=${password}`,
		'-e',
		'POSTGRES_DB=pluxum_accept',
		'-p',
		`127.0.0.1:${port}:5432`,
		'postgres:19.0-alpine',
	])
	try {
		await pollUntil(
			async () => {
				await execFileAsync('docker', [
					'exec',
					name,
					'pg_isready',
					'-U',
					'pluxum_accept',
					'-d',
					'pluxum_accept',
				])
				return true
			},
			'ephemeral PostgreSQL 19 container',
			30_000,
			250,
		)
		return {
			name,
			url: `postgres://pluxum_accept:${password}@127.0.0.1:${port}/pluxum_accept`,
		}
	} catch (error) {
		await execFileAsync('docker', ['rm', '-f', name]).catch(() => {})
		throw error
	}
}

class CookieJar {
	#cookies = new Map()

	ingest(response) {
		const values = response.headers.getSetCookie()
		const entries =
			values.length > 0
				? values
				: response.headers.get('set-cookie')
					? [response.headers.get('set-cookie')]
					: []
		for (const raw of entries) {
			const [pair = '', ...attrs] = raw.split(';')
			const eqIdx = pair.indexOf('=')
			if (eqIdx <= 0) continue
			const name = pair.slice(0, eqIdx).trim()
			const val = pair.slice(eqIdx + 1).trim()
			const maxAgeZero = attrs.some((attr) => /^max-age=0$/i.test(attr.trim()))
			if (maxAgeZero || val === '') {
				this.#cookies.delete(name)
			} else {
				this.#cookies.set(name, val)
			}
		}
	}

	header() {
		if (this.#cookies.size === 0) return undefined
		return [...this.#cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
	}
}

async function waitForServer(origin, proc, outputLines) {
	try {
		await pollUntil(
			async () => {
				if (proc.exitCode !== null) {
					throw new Error(
						`Server exited early (${proc.exitCode}). Logs:\n${outputLines.slice(-40).join('')}`,
					)
				}
				const res = await fetch(`${origin}/api/forum/ping`)
				return res.ok
			},
			`${origin}/api/forum/ping`,
			45_000,
			250,
		)
	} catch (error) {
		if (error instanceof Error && error.message.includes('Logs:')) throw error
		throw new Error(`${String(error)}\nLogs:\n${outputLines.slice(-40).join('')}`, { cause: error })
	}
}

async function apiRequest(origin, path, options = {}) {
	const { jar, method = 'GET', jsonBody, headers: extraHeaders = {} } = options
	const headers = new Headers(extraHeaders)
	if (method !== 'GET' && method !== 'HEAD' && !headers.has('origin')) {
		headers.set('origin', origin)
	}
	if (jar?.header() && !headers.has('cookie')) {
		headers.set('cookie', jar.header())
	}
	let body
	if (jsonBody !== undefined) {
		headers.set('content-type', 'application/json')
		body = JSON.stringify(jsonBody)
	}
	const res = await fetch(`${origin}${path}`, {
		method,
		headers,
		body,
		redirect: 'manual',
	})
	jar?.ingest(res)
	const contentType = res.headers.get('content-type') ?? ''
	if (contentType.includes('application/json')) {
		return { res, data: await res.json() }
	}
	return { res, data: await res.text() }
}

async function main() {
	const options = parseArgs(process.argv.slice(2))
	const tempRoot = await mkdtemp(resolve(tmpdir(), 'pluxum-web-v2-e2e-'))
	const containers = []
	let serverProc

	try {
		const webPort = await getFreePort()
		const origin = `http://127.0.0.1:${webPort}`

		let redisUrl = options.redisUrl
		if (!redisUrl) {
			const valkeyPort = await getFreePort()
			const valkeyContainer = await startDockerValkey(valkeyPort)
			containers.push(valkeyContainer)
			redisUrl = `redis://127.0.0.1:${valkeyPort}`
		}

		let databaseUrl = options.databaseUrl ?? ''
		if (options.mode === 'prod' && !databaseUrl) {
			const pgPort = await getFreePort()
			const pg = await startDockerPostgres(pgPort)
			containers.push(pg.name)
			databaseUrl = pg.url
		}

		const testLoginToken = `e2e-synth-token-${randomUUID()}`
		const testLoginTokenSha256 = createHash('sha256').update(testLoginToken).digest('hex')

		const redisConnections = JSON.stringify([
			{ id: 'session', url: redisUrl },
			{ id: 'cache', url: redisUrl, database: 1 },
			{ id: 'rates', url: redisUrl, database: 2 },
		])

		const childEnv = {
			// Never inherit the operator's storage endpoints or deployment configuration.
			PATH: process.env.PATH,
			HOME: tempRoot,
			PLUXUM_STORAGE_S3_ENDPOINT: '',
			PLUXUM_STORAGE_LEGACY_COMPAT: 'false',
			S3_BUCKETS: '',
			NODE_ENV: options.mode === 'prod' ? 'production' : 'development',
			HOST: '127.0.0.1',
			PORT: String(webPort),
			DATABASE_URL: databaseUrl,
			REDIS_URL: redisUrl,
			REDIS_CONNECTIONS: redisConnections,
			FORUM_TEST_REDIS_URL: '',
			PLUXUM_DATA_DIR: tempRoot,
			PLUXUM_PGLITE_DIR: resolve(tempRoot, 'pgdata'),
			PLUXUM_STORAGE_DIR: resolve(tempRoot, 'storage'),
			PLUXUM_SECRET_KEY_FILE: resolve(tempRoot, 'secret-keyring.json'),
			FORUM_PUBLIC_ORIGIN: options.mode === 'prod' ? '' : origin,
			FORUM_WEB_PUBLIC_ORIGIN: options.mode === 'prod' ? '' : origin,
			FORUM_WEB_DEV_ORIGIN: options.mode === 'prod' ? '' : origin,
			FORUM_TEST_LOGIN_TOKEN_SHA256: testLoginTokenSha256,
			FORUM_ADMIN_SUBJECTS: '',
			FORUM_OIDC_ISSUER: '',
			FORUM_OIDC_CLIENT_ID: '',
		}

		const outputLines = []
		const cmd =
			options.mode === 'prod'
				? [process.execPath, [resolve(WEB_DIR, 'build/server/index.js')]]
				: [resolve(WEB_DIR, 'node_modules/.bin/react-router'), ['dev']]

		console.log(`[v2-acceptance] starting apps/web (${options.mode}) at ${origin}`)
		serverProc = spawn(cmd[0], cmd[1], {
			cwd: WEB_DIR,
			env: childEnv,
			stdio: ['ignore', 'pipe', 'pipe'],
		})
		serverProc.stdout.on('data', (chunk) => outputLines.push(String(chunk)))
		serverProc.stderr.on('data', (chunk) => outputLines.push(String(chunk)))

		await waitForServer(origin, serverProc, outputLines)
		console.log('[v2-acceptance] server ready, running acceptance checks...')

		// 1. Health & SSR home page
		const ping = await apiRequest(origin, '/api/forum/ping')
		assert(ping.res.status === 200, `GET /api/forum/ping expected 200, got ${ping.res.status}`)
		assert(ping.data?.status === 'ok', 'ping status should be ok')

		const meta = await apiRequest(origin, '/api/forum/meta')
		assert(meta.res.status === 200, `GET /api/forum/meta expected 200, got ${meta.res.status}`)
		assert(meta.data?.search?.available === true, 'search plugin must be available')
		assert(meta.data?.auth?.password === true, 'password login must be available')

		const homeHtml = await fetch(`${origin}/`)
		assert(homeHtml.status === 200, `GET / expected 200, got ${homeHtml.status}`)
		assert((await homeHtml.text()).includes('<html'), 'GET / should return SSR HTML')

		// 2. Register synthetic users & test login/logout/re-login
		const aliceJar = new CookieJar()
		const bobJar = new CookieJar()
		const adminJar = new CookieJar()

		const aliceEmail = 'e2e-alice@example.invalid'
		const alicePass = 'E2EAcceptPass!2026'
		const aliceReg = await apiRequest(origin, '/api/forum/accounts/register', {
			method: 'POST',
			jar: aliceJar,
			headers: { 'x-forwarded-for': '203.0.113.50' },
			jsonBody: { email: aliceEmail, password: alicePass, displayName: 'E2E用户Alice' },
		})
		assert(aliceReg.res.status === 201, `register Alice expected 201, got ${aliceReg.res.status}`)
		assert(Boolean(aliceJar.header()), 'register Alice must set session cookie')

		const aliceMe = await apiRequest(origin, '/api/forum/accounts/me', { jar: aliceJar })
		assert(
			aliceMe.res.status === 200,
			`GET /api/forum/accounts/me expected 200, got ${aliceMe.res.status}`,
		)
		assert(aliceMe.data?.account?.email === aliceEmail, 'accounts/me email should match Alice')

		const badLogin = await apiRequest(origin, '/api/forum/accounts/login', {
			method: 'POST',
			jsonBody: { email: aliceEmail, password: 'WrongPassword!123' },
		})
		assert(badLogin.res.status === 422, `wrong password expected 422, got ${badLogin.res.status}`)

		const logout = await apiRequest(origin, '/api/forum/auth/logout', {
			method: 'POST',
			jar: aliceJar,
		})
		assert(logout.res.status === 303, `logout expected 303, got ${logout.res.status}`)
		assert(!aliceJar.header(), 'logout must clear session cookie')

		const aliceLogin = await apiRequest(origin, '/api/forum/accounts/login', {
			method: 'POST',
			jar: aliceJar,
			jsonBody: { email: aliceEmail, password: alicePass },
		})
		assert(aliceLogin.res.status === 200, `login Alice expected 200, got ${aliceLogin.res.status}`)
		assert(Boolean(aliceJar.header()), 'login Alice must set session cookie')

		const bobReg = await apiRequest(origin, '/api/forum/accounts/register', {
			method: 'POST',
			jar: bobJar,
			headers: { 'x-forwarded-for': '203.0.113.51' },
			jsonBody: {
				email: 'e2e-bob@example.invalid',
				password: 'E2EBobPass!2026',
				displayName: 'E2E用户Bob',
			},
		})
		assert(bobReg.res.status === 201, `register Bob expected 201, got ${bobReg.res.status}`)

		// 3. Admin bootstrap via test-login & create board category
		const adminLogin = await apiRequest(origin, '/api/forum/auth/test-login', {
			method: 'POST',
			jar: adminJar,
			headers: { 'x-test-login-token': testLoginToken },
			jsonBody: { name: 'e2e-admin', admin: true },
		})
		assert(
			adminLogin.res.status === 200,
			`admin test-login expected 200, got ${adminLogin.res.status}`,
		)

		const categoryRes = await apiRequest(origin, '/api/forum/categories', {
			method: 'POST',
			jar: adminJar,
			jsonBody: {
				name: 'E2E 验收版块',
				slug: 'e2e-acceptance',
				description: '临时隔离测试版块',
			},
		})
		assert(
			categoryRes.res.status === 201,
			`createCategory expected 201, got ${categoryRes.res.status}`,
		)

		// 4. Attachment upload & download
		const pngUpload = await apiRequest(origin, '/api/forum/ext/forum-attachments/upload', {
			method: 'POST',
			jar: aliceJar,
			jsonBody: {
				filename: 'e2e-pixel.png',
				contentType: 'image/png',
				dataBase64: TINY_PNG.toString('base64'),
			},
		})
		assert(pngUpload.res.status === 200, `upload PNG expected 200, got ${pngUpload.res.status}`)
		assert(pngUpload.data?.isImage === true, 'uploaded PNG should have isImage=true')

		const pngDownload = await fetch(`${origin}${pngUpload.data.url}`)
		assert(pngDownload.status === 200, `download PNG expected 200, got ${pngDownload.status}`)
		assert(
			pngDownload.headers.get('x-content-type-options') === 'nosniff',
			'attachment download must include x-content-type-options: nosniff',
		)
		const pngEtag = pngDownload.headers.get('etag')
		assert(Boolean(pngEtag), 'attachment download must include ETag')
		assert(
			Buffer.from(await pngDownload.arrayBuffer()).equals(TINY_PNG),
			'downloaded PNG bytes must match uploaded bytes',
		)
		const pngCached = await fetch(`${origin}${pngUpload.data.url}`, {
			headers: { 'if-none-match': pngEtag },
		})
		assert(
			pngCached.status === 304,
			`conditional ETag download expected 304, got ${pngCached.status}`,
		)

		// 5. Thread & reply posting
		const title = 'E2E 量子搜索与附件验收主题'
		const threadRes = await apiRequest(origin, '/api/forum/threads', {
			method: 'POST',
			jar: aliceJar,
			jsonBody: {
				categoryId: categoryRes.data.id,
				title,
				body: `正文验证 PluxumE2EAcceptance。\n\n![e2e](${pngUpload.data.url})`,
			},
		})
		assert(threadRes.res.status === 201, `createThread expected 201, got ${threadRes.res.status}`)

		const replyRes = await apiRequest(origin, `/api/forum/threads/${threadRes.data.id}/posts`, {
			method: 'POST',
			jar: bobJar,
			jsonBody: { body: 'Bob 的 E2E 回复验证 E2EReplyMarker。' },
		})
		assert(replyRes.res.status === 201, `createPost expected 201, got ${replyRes.res.status}`)

		const threadPageHtml = await fetch(`${origin}/c/e2e-acceptance/t/${threadRes.data.ref}`)
		assert(
			threadPageHtml.status === 200,
			`SSR thread page expected 200, got ${threadPageHtml.status}`,
		)
		const threadHtmlText = await threadPageHtml.text()
		assert(threadHtmlText.includes(title), 'SSR thread page must render thread title')
		assert(threadHtmlText.includes('E2EReplyMarker'), 'SSR thread page must render reply content')

		// 6. Search indexing & query (API + SSR page)
		const searchApi = await apiRequest(
			origin,
			`/api/forum/search?q=${encodeURIComponent('量子搜索')}`,
		)
		assert(
			searchApi.res.status === 200,
			`GET /api/forum/search expected 200, got ${searchApi.res.status}`,
		)
		assert(searchApi.data?.total === 1, `expected 1 search hit, got ${searchApi.data?.total}`)

		const replySearchApi = await apiRequest(
			origin,
			`/api/forum/search?q=${encodeURIComponent('E2EReplyMarker')}`,
		)
		assert(replySearchApi.data?.total === 1, 'reply marker must be indexed and searchable')

		const searchPageHtml = await fetch(`${origin}/search?q=${encodeURIComponent('量子搜索')}`)
		assert(searchPageHtml.status === 200, `SSR /search expected 200, got ${searchPageHtml.status}`)
		assert(
			(await searchPageHtml.text()).includes(title),
			'SSR /search page must render matching thread title',
		)

		// 7. Edit and delete post updates search index cleanly
		const editReply = await apiRequest(origin, `/api/forum/posts/${replyRes.data.id}`, {
			method: 'PATCH',
			jar: bobJar,
			jsonBody: { body: 'E2E 回复更新：E2EUpdatedMarker。' },
		})
		assert(editReply.res.status === 200, `PATCH post expected 200, got ${editReply.res.status}`)

		const updatedSearch = await apiRequest(
			origin,
			`/api/forum/search?q=${encodeURIComponent('E2EUpdatedMarker')}`,
		)
		assert(updatedSearch.data?.total === 1, 'updated reply marker must be searchable')

		const delReply = await apiRequest(origin, `/api/forum/posts/${replyRes.data.id}`, {
			method: 'DELETE',
			jar: bobJar,
		})
		assert(delReply.res.status === 204, `DELETE post expected 204, got ${delReply.res.status}`)

		const afterDelSearch = await apiRequest(
			origin,
			`/api/forum/search?q=${encodeURIComponent('E2EUpdatedMarker')}`,
		)
		assert(afterDelSearch.data?.total === 0, 'deleted reply must be removed from search index')

		console.log(
			`[v2-acceptance] PASS (${options.mode}): login, category, attachment upload/download, thread+reply posting, search index+query, and SSR pages verified.`,
		)
	} finally {
		await stopChildProcess(serverProc)
		await Promise.all(
			containers
				.toReversed()
				.map((name) => execFileAsync('docker', ['rm', '-f', name]).catch(() => {})),
		)
		if (!options.keepTemp) {
			await rm(tempRoot, { recursive: true, force: true }).catch(() => {})
		} else {
			console.log(`[v2-acceptance] kept temp directory: ${tempRoot}`)
		}
	}
}

await main()
