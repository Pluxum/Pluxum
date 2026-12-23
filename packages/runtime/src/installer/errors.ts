const ERROR_STATUS_BY_CODE = {
	INTEGRITY_MISMATCH: 422,
	SYMLINK_VIOLATION: 422,
	COOLDOWN_BLOCKED: 409,
	DESTRUCTIVE_SQL_UNCONFIRMED: 409,
	ORIGIN_CHANGE_UNCONFIRMED: 409,
	ADVISORY_BLOCKED: 409,
	UNKNOWN_VERSION: 404,
	INVALID_REVIEW: 400,
	STAGED_FILES_CHANGED: 409,
	INVALID_PACKAGE_SPEC: 400,
	PACKAGE_NOT_FOUND: 404,
	REGISTRY_UNAVAILABLE: 502,
	MARKET_UNAVAILABLE: 502,
	ARCHIVE_TOO_LARGE: 422,
	ARCHIVE_REJECTED: 422,
	PROVENANCE_INVALID: 422,
	PROVENANCE_UNAVAILABLE: 502,
	ENGINE_INCOMPATIBLE: 422,
	MANIFEST_MISMATCH: 422,
	PLUGIN_ID_CONFLICT: 409,
	SOURCE_MISMATCH: 409,
	VERSION_ALREADY_INSTALLED: 409,
	DOWNGRADE_BLOCKED: 409,
	MISSING_SERVICES: 409,
	SERVICE_CONFLICT: 409,
	SAFE_MODE: 409,
	RESTART_REQUIRED: 409,
	MIGRATION_FAILED: 422,
	ACTIVATION_FAILED: 422,
} as const

export type PluginInstallErrorCode = keyof typeof ERROR_STATUS_BY_CODE

export class PluginInstallError extends Error {
	readonly code: PluginInstallErrorCode
	readonly status: number
	readonly details: Readonly<Record<string, unknown>> | undefined

	constructor(
		code: PluginInstallErrorCode,
		message: string,
		details?: Readonly<Record<string, unknown>>,
		options?: { cause?: unknown },
	) {
		super(message, options)
		this.name = 'PluginInstallError'
		this.code = code
		this.status = ERROR_STATUS_BY_CODE[code]
		this.details = details
	}
}
