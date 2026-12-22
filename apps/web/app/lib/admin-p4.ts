// Shared DTOs, pure helpers, and SSR fetch helper for the P4 /admin pages
// (Overview, Plugins + Schema Config, and Audit).

import type { PluginAdvisory } from './plugin-safety'

export type AdminPluginStatus =
	| 'registered'
	| 'running'
	| 'stopped'
	| 'failed'
	| 'missing-deps'
	/** Stopped because the safety list calls it malicious. */
	| 'quarantined'

export interface JsonSchemaUiHints {
	readonly widget?: 'password' | 'textarea' | 'select' | 'switch' | 'json' | (string & {})
	readonly placeholder?: string
	readonly order?: readonly string[]
	readonly group?: string
	readonly sensitive?: boolean
	readonly hidden?: boolean
}

export interface JsonSchemaProperty {
	readonly type?:
		| 'string'
		| 'number'
		| 'integer'
		| 'boolean'
		| 'object'
		| 'array'
		| 'null'
		| readonly string[]
	readonly title?: string
	readonly description?: string
	readonly default?: unknown
	readonly enum?: readonly (string | number | boolean)[]
	readonly enumNames?: readonly string[]
	readonly minimum?: number
	readonly maximum?: number
	readonly minLength?: number
	readonly maxLength?: number
	readonly pattern?: string
	readonly format?: string
	readonly writeOnly?: boolean
	readonly properties?: Readonly<Record<string, JsonSchemaProperty>>
	readonly required?: readonly string[]
	readonly items?: JsonSchemaProperty
	readonly 'x-ui'?: JsonSchemaUiHints
}

export interface PluginConfigSchema extends JsonSchemaProperty {
	readonly type: 'object'
	readonly properties?: Readonly<Record<string, JsonSchemaProperty>>
	readonly required?: readonly string[]
}

export interface AdminPluginRecord {
	readonly id: string
	readonly status: AdminPluginStatus
	readonly provides?: string
	readonly error?: string
	readonly missingDependencies?: readonly string[]
	readonly version?: string
	readonly source?: string
	readonly enabled?: boolean
	readonly safeMode?: boolean
	readonly configSchema?: PluginConfigSchema | null
	readonly configValue?: Record<string, unknown> | null
	readonly configRevision?: number | null
	readonly secretKeys?: readonly string[]
	readonly installed?: AdminInstalledPlugin
	/** `false`: installed, but not in memory (it failed to load, or safe mode is on). */
	readonly loaded?: boolean
}

/** What only plugins installed from npm have. */
export interface AdminInstalledPlugin {
	readonly packageName: string
	readonly title?: Readonly<Record<string, string>>
	/** Every version kept on the host, newest first. */
	readonly versions: readonly AdminInstalledVersion[]
	/** Recalls of the active version, worst first. */
	readonly advisories: readonly PluginAdvisory[]
	readonly quarantined: boolean
}

export interface AdminInstalledVersion {
	readonly version: string
	readonly installedAt: string
	readonly active: boolean
}

export interface AdminPluginsResponse {
	readonly epoch: number
	readonly installAvailable?: boolean
	readonly plugins: readonly AdminPluginRecord[]
	readonly safeMode?: boolean
	readonly restartSuggested?: boolean
}

export interface EventLoopLagStats {
	readonly enabled?: boolean
	readonly resolutionMs?: number
	readonly minMs?: number
	readonly maxMs?: number
	readonly meanMs?: number
	readonly p50Ms?: number
	readonly p95Ms?: number
	readonly p99Ms?: number
}

export interface SlowPluginOperationMetric {
	readonly pluginId: string
	readonly kind: string
	readonly name: string
	readonly count: number
	readonly errorCount: number
	readonly totalMs: number
	readonly maxMs: number
	readonly avgMs: number
	readonly lastError: string | null
	readonly lastErrorAt: string | null
}

export interface SlowPluginMetric {
	readonly pluginId: string
	readonly count: number
	readonly errorCount: number
	readonly totalMs: number
	readonly maxMs: number
	readonly avgMs: number
	readonly lastError: string | null
	readonly lastErrorAt: string | null
	readonly slowestOperation?: SlowPluginOperationMetric | null
}

export interface AdminAuditEntry {
	readonly id: string
	readonly actorId: string | null
	readonly action: string
	readonly targetType: string | null
	readonly targetId: string | null
	readonly detail?: Record<string, unknown> | null
	readonly createdAt: string
}

export type AdminOpsComponentState = 'ready' | 'fallback' | 'unconfigured'

export interface AdminOpsComponentStatus {
	readonly available: boolean
	readonly status?: AdminOpsComponentState | (string & {})
	readonly detail?: string
}

export type AdminOverviewHealth = 'ok' | 'degraded'

export interface AdminOverviewResponse {
	readonly health: AdminOverviewHealth
	readonly version: string
	readonly epoch: number
	readonly uptimeSeconds: number
	readonly safeMode: boolean
	readonly restartSuggested: boolean
	readonly eventLoop: EventLoopLagStats | null
	readonly slowPlugins: readonly SlowPluginMetric[]
	readonly recentAudit: readonly AdminAuditEntry[]
	readonly components: Readonly<Record<string, AdminOpsComponentStatus>>
}

export interface AdminOpsResponse {
	readonly status: string
	readonly version: string
	readonly safeMode: boolean
	readonly restartSuggested: boolean
	readonly components: Readonly<Record<string, AdminOpsComponentStatus>>
	readonly availableActions: readonly string[]
}

export interface AdminSudoStatus {
	readonly active: boolean
	readonly method?: 'password' | 'passkey' | 'oidc' | (string & {})
	readonly expiresAt?: number | string
	readonly remainingMs: number
	readonly methods?: readonly ('password' | 'passkey' | 'oidc')[]
	readonly oidcLabel?: string | null
}

const OIDC_EN_PREFIX_RE =
	/^(?:sign\s+in\s+with|log\s+in\s+with|login\s+with|continue\s+with)(?:\s+|$)/i
const OIDC_ZH_WRAP_RE = /^(?:使用|通过)\s*(.+?)\s*(?:登录|登陆|验证)?$/

/** Extracts the provider name from an OIDC login button label (e.g. "Sign in with FSAG" -> "FSAG"). */
export function formatOidcProviderName(label: string | null | undefined): string {
	const trimmed = label?.trim() ?? ''
	if (trimmed === '') return 'OIDC'
	const withoutEn = trimmed.replace(OIDC_EN_PREFIX_RE, '').trim()
	const withoutZh = withoutEn.replace(OIDC_ZH_WRAP_RE, '$1').trim()
	const cleaned = withoutZh.replace(/\s*(?:登录|登陆)$/, '').trim()
	return cleaned || 'OIDC'
}

export const ADMIN_OPS_COMPONENT_KEYS = [
	'db',
	'redis',
	'cache',
	'storage',
	'jobs',
	'workers',
] as const

export type AdminOpsComponentKey = (typeof ADMIN_OPS_COMPONENT_KEYS)[number]

export type AdminOpsActionKey =
	| 'redis-ping'
	| 'search-reindex'
	| 'og-cache-clear'
	| 'mail-test'
	| 'bounty-expire'
	| 'digest-send'
	| 'jobs-run-scheduled'

export interface AdminOpsActionCatalogEntry {
	readonly key: AdminOpsActionKey
	readonly endpoint: string
}

export interface ResolvedAdminOpsAction extends AdminOpsActionCatalogEntry {
	readonly available: boolean
}

export const ADMIN_OPS_ACTION_CATALOG: readonly AdminOpsActionCatalogEntry[] = [
	{ key: 'redis-ping', endpoint: '/admin/ops/redis-ping' },
	{ key: 'search-reindex', endpoint: '/admin/ops/search-reindex' },
	{ key: 'og-cache-clear', endpoint: '/admin/ops/og-cache-clear' },
	{ key: 'mail-test', endpoint: '/admin/ops/mail-test' },
	{ key: 'bounty-expire', endpoint: '/admin/ops/bounty-expire' },
	{ key: 'digest-send', endpoint: '/admin/ops/digest-send' },
	{ key: 'jobs-run-scheduled', endpoint: '/admin/ops/jobs-run-scheduled' },
]

/** Marks each cataloged ops action as available based on backend-reported `availableActions`. */
export function resolveAdminOpsActions(
	availableActions: readonly string[] | undefined,
): readonly ResolvedAdminOpsAction[] {
	const enabled = new Set(availableActions ?? [])
	return ADMIN_OPS_ACTION_CATALOG.map((item) => ({
		...item,
		available: enabled.has(item.key),
	}))
}

export type AdminRuntimeMutationResult<T> =
	| Readonly<{ ok: true; data: T }>
	| Readonly<{
			ok: false
			status: number
			code?: string
			message: string
			sudoRequired: boolean
			unauthenticated: boolean
			unavailable: boolean
	  }>

export interface AdminAuditFilter {
	readonly action?: string
	readonly targetType?: string
	readonly actorId?: string
	readonly page?: number
	readonly pageSize?: number
}

export interface AdminAuditResponse {
	readonly items: readonly AdminAuditEntry[]
	readonly total: number
	readonly page?: number
	readonly pageSize?: number
}

export interface AdminPluginCounts {
	readonly total: number
	readonly running: number
	readonly failed: number
	readonly missingDeps: number
	readonly quarantined: number
	readonly stopped: number
	readonly registered: number
}

export type RuntimeFetchResult<T> =
	| Readonly<{ ok: true; available: true; value: T }>
	| Readonly<{ ok: false; available: false; status: number }>
	| Readonly<{ ok: false; available: true; status: number; code: string; message: string }>

export function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function cloneConfigValue<T>(value: T): T {
	if (Array.isArray(value)) {
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- preserves array shape for JSON config cloning
		return value.map((item) => cloneConfigValue(item)) as T
	}
	if (isPlainObject(value)) {
		const out: Record<string, unknown> = {}
		for (const [key, entry] of Object.entries(value)) {
			out[key] = cloneConfigValue(entry)
		}
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- preserves object shape for JSON config cloning
		return out as T
	}
	return value
}

/** Returns the first non-null JSON Schema type declared on a property. */
export function schemaPrimaryType(schema: JsonSchemaProperty): string | undefined {
	if (typeof schema.type === 'string') return schema.type
	if (Array.isArray(schema.type)) {
		return schema.type.find((item) => item !== 'null') ?? schema.type[0]
	}
	if (schema.properties !== undefined) return 'object'
	if (schema.items !== undefined) return 'array'
	return undefined
}

/** True when a schema field holds a write-only secret that must never be pre-filled. */
export function isSecretField(schema: JsonSchemaProperty): boolean {
	return (
		schema.writeOnly === true ||
		schema['x-ui']?.widget === 'password' ||
		schema['x-ui']?.sensitive === true
	)
}

/** Extracts default values from a JSON Schema object, omitting write-only secrets. */
export function extractPluginConfigDefaults(
	schema: PluginConfigSchema | JsonSchemaProperty | null | undefined,
): Record<string, unknown> {
	if (!schema || !schema.properties) return {}
	const defaults: Record<string, unknown> = {}
	for (const [key, prop] of Object.entries(schema.properties)) {
		if (isSecretField(prop)) continue
		if (prop.default !== undefined) {
			defaults[key] = cloneConfigValue(prop.default)
			continue
		}
		const primaryType = schemaPrimaryType(prop)
		if (primaryType === 'object' && prop.properties !== undefined) {
			const nested = extractPluginConfigDefaults(prop)
			if (Object.keys(nested).length > 0) defaults[key] = nested
		}
	}
	return defaults
}

function isEmptyValue(value: unknown): boolean {
	if (value === undefined || value === null) return true
	if (typeof value === 'string') return value.trim() === ''
	return false
}

function hasConfiguredSecret(
	configuredSecrets: ReadonlySet<string> | undefined,
	path: string,
	key: string,
): boolean {
	if (!configuredSecrets) return false
	return configuredSecrets.has(path) || configuredSecrets.has(key)
}

function validateProperty(
	schema: JsonSchemaProperty,
	value: unknown,
	path: string,
	key: string,
	required: boolean,
	errors: Record<string, string>,
	configuredSecrets?: ReadonlySet<string>,
): void {
	const secret = isSecretField(schema)
	if (isEmptyValue(value)) {
		if (required && !(secret && hasConfiguredSecret(configuredSecrets, path, key))) {
			errors[path] = '此项为必填'
		}
		return
	}

	const primaryType = schemaPrimaryType(schema)
	if (schema.enum !== undefined && schema.enum.length > 0) {
		if (!schema.enum.some((candidate) => Object.is(candidate, value))) {
			errors[path] = '不在可选范围内'
			return
		}
	}

	if (primaryType === 'string') {
		if (typeof value !== 'string') {
			errors[path] = '需要填写文本'
			return
		}
		if (schema.minLength !== undefined && value.length < schema.minLength) {
			errors[path] = `长度不能少于 ${schema.minLength}`
			return
		}
		if (schema.maxLength !== undefined && value.length > schema.maxLength) {
			errors[path] = `长度不能超过 ${schema.maxLength}`
			return
		}
		if (schema.pattern !== undefined) {
			try {
				if (!new RegExp(schema.pattern).test(value)) {
					errors[path] = '格式不符合要求'
					return
				}
			} catch {
				// Ignore invalid schema regex rather than crashing the form.
			}
		}
		return
	}

	if (primaryType === 'number' || primaryType === 'integer') {
		if (typeof value !== 'number' || !Number.isFinite(value)) {
			errors[path] = primaryType === 'integer' ? '需要填写整数' : '需要填写数字'
			return
		}
		if (primaryType === 'integer' && !Number.isInteger(value)) {
			errors[path] = '需要填写整数'
			return
		}
		if (schema.minimum !== undefined && value < schema.minimum) {
			errors[path] = `不能小于 ${schema.minimum}`
			return
		}
		if (schema.maximum !== undefined && value > schema.maximum) {
			errors[path] = `不能大于 ${schema.maximum}`
			return
		}
		return
	}

	if (primaryType === 'boolean') {
		if (typeof value !== 'boolean') {
			errors[path] = '需要选择是或否'
		}
		return
	}

	if (primaryType === 'array') {
		if (!Array.isArray(value)) {
			errors[path] = '需要填写列表'
			return
		}
		if (schema.items !== undefined) {
			for (let index = 0; index < value.length; index += 1) {
				validateProperty(
					schema.items,
					value[index],
					`${path}.${index}`,
					String(index),
					false,
					errors,
					configuredSecrets,
				)
			}
		}
		return
	}

	if (primaryType === 'object') {
		if (!isPlainObject(value)) {
			errors[path] = '需要填写对象'
			return
		}
		if (schema.properties !== undefined) {
			const nestedRequired = new Set(schema.required ?? [])
			for (const [childKey, childSchema] of Object.entries(schema.properties)) {
				const childPath = `${path}.${childKey}`
				validateProperty(
					childSchema,
					value[childKey],
					childPath,
					childKey,
					nestedRequired.has(childKey),
					errors,
					configuredSecrets,
				)
			}
		}
	}
}

/** Validates a config object against its JSON Schema for instant client-side feedback. */
export function validateConfigValue(
	schema: PluginConfigSchema | JsonSchemaProperty | null | undefined,
	value: unknown,
	options?: Readonly<{ configuredSecrets?: ReadonlySet<string> | readonly string[] }>,
): Record<string, string> {
	const errors: Record<string, string> = {}
	if (!schema || !schema.properties) return errors
	if (!isPlainObject(value)) {
		errors[''] = '需要填写对象'
		return errors
	}
	const secretSet =
		options?.configuredSecrets === undefined
			? undefined
			: options.configuredSecrets instanceof Set
				? options.configuredSecrets
				: new Set(options.configuredSecrets)
	const requiredKeys = new Set(schema.required ?? [])
	for (const [key, prop] of Object.entries(schema.properties)) {
		validateProperty(prop, value[key], key, key, requiredKeys.has(key), errors, secretSet)
	}
	return errors
}

/** Counts plugins by lifecycle status for the overview summary cards. */
export function countPluginsByStatus(plugins: readonly AdminPluginRecord[]): AdminPluginCounts {
	let running = 0
	let failed = 0
	let missingDeps = 0
	let quarantined = 0
	let stopped = 0
	let registered = 0
	for (const plugin of plugins) {
		switch (plugin.status) {
			case 'running':
				running += 1
				break
			case 'failed':
				failed += 1
				break
			case 'missing-deps':
				missingDeps += 1
				break
			case 'quarantined':
				quarantined += 1
				break
			case 'stopped':
				stopped += 1
				break
			case 'registered':
				registered += 1
				break
		}
	}
	return {
		total: plugins.length,
		running,
		failed,
		missingDeps,
		quarantined,
		stopped,
		registered,
	}
}

/** Builds a URL query string for `GET /api/forum/admin/audit` (empty string when default). */
export function buildAuditQueryString(filter: AdminAuditFilter): string {
	const params = new URLSearchParams()
	const action = filter.action?.trim()
	const targetType = filter.targetType?.trim()
	const actorId = filter.actorId?.trim()
	if (action) params.set('action', action)
	if (targetType) params.set('targetType', targetType)
	if (actorId) params.set('actorId', actorId)
	if (filter.page !== undefined && Number.isInteger(filter.page) && filter.page > 1) {
		params.set('page', String(filter.page))
	}
	if (filter.pageSize !== undefined && Number.isInteger(filter.pageSize) && filter.pageSize > 0) {
		params.set('pageSize', String(filter.pageSize))
	}
	const qs = params.toString()
	return qs === '' ? '' : `?${qs}`
}

/** Builds the backend CSV export URL for `GET /api/forum/admin/audit?format=csv` without paging params. */
export function buildAuditCsvUrl(filter: AdminAuditFilter): string {
	const params = new URLSearchParams()
	const action = filter.action?.trim()
	const targetType = filter.targetType?.trim()
	const actorId = filter.actorId?.trim()
	if (action) params.set('action', action)
	if (targetType) params.set('targetType', targetType)
	if (actorId) params.set('actorId', actorId)
	params.set('format', 'csv')
	return `/api/forum/admin/audit?${params.toString()}`
}

/** Formats an audit entry's `detail` object as a compact single-line summary for tables. */
export function summarizeAuditDetail(entry: AdminAuditEntry): string {
	const detail = entry.detail
	if (isPlainObject(detail)) {
		const pairs = Object.entries(detail)
		if (pairs.length > 0) {
			return pairs
				.map(([key, value]) => {
					const formatted =
						value === null
							? 'null'
							: typeof value === 'string'
								? value
								: typeof value === 'number' || typeof value === 'boolean'
									? String(value)
									: JSON.stringify(value)
					return `${key}=${formatted}`
				})
				.join(', ')
		}
	}
	if (entry.targetType || entry.targetId) {
		return `${entry.targetType ?? ''}${entry.targetId ? `:${entry.targetId}` : ''}`
	}
	return '—'
}

const CSV_FORMULA_TRIGGER_RE = /^[=+\-@\t\r]/

function csvCell(value: unknown): string {
	if (value === null || value === undefined) return ''
	const text =
		typeof value === 'string'
			? value
			: typeof value === 'number' || typeof value === 'boolean'
				? String(value)
				: JSON.stringify(value)
	const neutralized = CSV_FORMULA_TRIGGER_RE.test(text) ? `'${text}` : text
	if (/[",\r\n]/.test(neutralized)) {
		return `"${neutralized.replaceAll('"', '""')}"`
	}
	return neutralized
}

const AUDIT_CSV_HEADER = 'id,actor_id,action,target_type,target_id,detail,created_at'

/** Formats audit log entries as RFC 4180 CSV text with formula-injection neutralization, matching backend `serializeAuditLogCsv`. */
export function formatAuditCsv(entries: readonly AdminAuditEntry[]): string {
	const rows = entries.map((entry) =>
		[
			entry.id,
			entry.actorId ?? '',
			entry.action,
			entry.targetType ?? '',
			entry.targetId ?? '',
			entry.detail === undefined || entry.detail === null ? '' : JSON.stringify(entry.detail),
			entry.createdAt,
		]
			.map(csvCell)
			.join(','),
	)
	return `${[AUDIT_CSV_HEADER, ...rows].join('\r\n')}\r\n`
}

/** Client-safe download helper for JSON/CSV exports. */
export function downloadTextFile(filename: string, content: string, mimeType: string): void {
	if (typeof document === 'undefined' || typeof URL === 'undefined') return
	const blob = new Blob([content], { type: mimeType })
	const url = URL.createObjectURL(blob)
	const link = document.createElement('a')
	link.href = url
	link.download = filename
	link.style.display = 'none'
	document.body.append(link)
	link.click()
	link.remove()
	setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** Formats uptime seconds as compact duration (`2d 4h`, `3h 12m`, `45m 8s`). */
export function formatUptime(uptimeSec: number | undefined): string {
	if (uptimeSec === undefined || !Number.isFinite(uptimeSec) || uptimeSec < 0) return '—'
	const total = Math.floor(uptimeSec)
	const days = Math.floor(total / 86_400)
	const hours = Math.floor((total % 86_400) / 3_600)
	const minutes = Math.floor((total % 3_600) / 60)
	const seconds = total % 60
	if (days > 0) return `${days}d ${hours}h`
	if (hours > 0) return `${hours}h ${minutes}m`
	if (minutes > 0) return `${minutes}m ${seconds}s`
	return `${seconds}s`
}

const IN_PROCESS_API_FETCH = Symbol.for('pluxum.web.inProcessApiFetch')

type InProcessApiFetch = (request: Request) => Promise<Response>

function dispatchRuntimeRequest(targetRequest: Request): Promise<Response> {
	const bound: unknown = Reflect.get(globalThis, IN_PROCESS_API_FETCH)
	if (typeof bound === 'function') {
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- bound by forum-api.server.ts at server startup
		return (bound as InProcessApiFetch)(targetRequest)
	}
	return fetch(targetRequest)
}

function resolveRuntimeUrl(request: Request, path: string): URL {
	const base =
		request.url.startsWith('http://') || request.url.startsWith('https://')
			? request.url
			: 'http://pluxum.internal'
	const fullPath = path.startsWith('/api/forum') ? path : `/api/forum${path}`
	return new URL(fullPath, base)
}

function parseJsonBody(raw: string): unknown {
	try {
		return raw === '' ? null : JSON.parse(raw)
	} catch {
		return null
	}
}

function formatRuntimeErrorMessage(code: string, status: number, rawMessage: string): string {
	if (status === 401 || code === 'unauthorized') return '登录状态已失效，请重新登录'
	if (status === 501 || code === 'not_implemented') return '当前站点暂未启用此功能'
	if (code === 'protected_plugin') return rawMessage || '核心内置插件不允许停用'
	if (code === 'secret_write_failed')
		return rawMessage ? `密钥保存失败：${rawMessage}` : '密钥保存失败'
	if (code === 'config_apply_failed')
		return rawMessage ? `配置应用失败（已回滚）：${rawMessage}` : '配置应用失败'
	return rawMessage || `HTTP ${status}`
}

function extractApiError(
	body: unknown,
	status: number,
): { readonly code: string; readonly message: string } {
	if (isPlainObject(body) && isPlainObject(body.error)) {
		const code = typeof body.error.code === 'string' ? body.error.code : 'internal'
		const rawMessage = typeof body.error.message === 'string' ? body.error.message : ''
		return { code, message: formatRuntimeErrorMessage(code, status, rawMessage) }
	}
	const code = status === 401 ? 'unauthorized' : status >= 500 ? 'unavailable' : 'internal'
	return { code, message: formatRuntimeErrorMessage(code, status, '') }
}

/** Returns true when an API error payload indicates sudo re-authentication is required. */
export function isSudoRequiredError(payload: unknown): boolean {
	return (
		isPlainObject(payload) && isPlainObject(payload.error) && payload.error.code === 'SUDO_REQUIRED'
	)
}

function resolveClientRuntimePath(path: string): string {
	if (path.startsWith('/api/forum')) return path
	return `/api/forum${path.startsWith('/') ? path : `/${path}`}`
}

/**
 * Same-origin client mutation helper for `/api/forum/admin/*` endpoints.
 * Surfaces typed `sudoRequired` and `unavailable` flags so admin UI can render accurate
 * inline notices without faking success or swallowing auth challenges.
 */
export async function mutateAdminRuntimeJson<T>(
	path: string,
	init?: RequestInit,
): Promise<AdminRuntimeMutationResult<T>> {
	const headers = new Headers(init?.headers)
	if (!headers.has('accept')) headers.set('accept', 'application/json')
	if (
		init?.body !== undefined &&
		!(init.body instanceof FormData) &&
		!(init.body instanceof Blob) &&
		!headers.has('content-type')
	) {
		headers.set('content-type', 'application/json')
	}

	let response: Response
	try {
		response = await fetch(resolveClientRuntimePath(path), {
			...init,
			headers,
			credentials: init?.credentials ?? 'same-origin',
		})
	} catch {
		return {
			ok: false,
			status: 0,
			code: 'unavailable',
			message: '管理服务暂时不可用',
			sudoRequired: false,
			unauthenticated: false,
			unavailable: true,
		}
	}

	const raw = response.status === 204 ? '' : await response.text().catch(() => '')
	const body: unknown = parseJsonBody(raw)

	if (!response.ok) {
		const unavailable =
			response.status === 404 || response.status === 405 || response.status === 501
		const sudoRequired = isSudoRequiredError(body)
		const error = extractApiError(body, response.status)
		return {
			ok: false,
			status: response.status,
			code:
				unavailable && !(isPlainObject(body) && isPlainObject(body.error))
					? 'unavailable'
					: error.code,
			message: error.message,
			sudoRequired,
			unauthenticated: response.status === 401 || error.code === 'unauthorized',
			unavailable,
		}
	}

	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- runtime admin endpoint returns typed JSON DTO
	return { ok: true, data: body as T }
}

/**
 * Fetches JSON from an `/api/forum/...` admin runtime endpoint using the same in-process Hono
 * dispatcher as `forum-api.server.ts`. Distinguishes `404`/`405`/`501` (not yet wired) from
 * auth/server errors so P4 pages render gracefully before every backend endpoint is connected.
 */
export async function fetchAdminRuntimeJson<T>(
	request: Request,
	path: string,
): Promise<RuntimeFetchResult<T>> {
	const headers = new Headers({ accept: 'application/json' })
	for (const name of ['cookie', 'origin']) {
		const value = request.headers.get(name)
		if (value !== null) headers.set(name, value)
	}
	let response: Response
	try {
		response = await dispatchRuntimeRequest(
			new Request(resolveRuntimeUrl(request, path), {
				method: 'GET',
				headers,
				signal: request.signal,
			}),
		)
	} catch (error) {
		if (request.signal.aborted) throw error
		return {
			ok: false,
			available: true,
			status: 502,
			code: 'unavailable',
			message: '管理服务暂时不可用',
		}
	}
	if (response.status === 404 || response.status === 405 || response.status === 501) {
		return { ok: false, available: false, status: response.status }
	}
	const raw = await response.text().catch(() => '')
	const body: unknown = parseJsonBody(raw)
	if (!response.ok) {
		const error = extractApiError(body, response.status)
		return {
			ok: false,
			available: true,
			status: response.status,
			code: error.code,
			message: error.message,
		}
	}
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- runtime admin endpoint returns typed JSON DTO
	return { ok: true, available: true, value: body as T }
}
