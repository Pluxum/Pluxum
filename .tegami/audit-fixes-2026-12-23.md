---
packages:
  '@pluxum/domain':
    type: minor
  '@pluxum/runtime':
    type: minor
  '@pluxum/sdk':
    type: minor
  '@pluxum/ui':
    type: minor
---

## Reliability, security hardening, and plugin management fixes

- **Runtime lifecycle & admin API (`@pluxum/runtime`)**:
  - Serialized plugin enable/disable/config/install mutations in a single queue and restarted
    running/enabled dependents in topological order after `start` and config rollbacks.
  - Protected `auth` and `api` alongside `host-ingress` and `core`, returning `protected`,
    `dependents`, and `missing` in `GET /admin/plugins`, and reporting dependency-stopped plugins
    as `missing-deps`.
  - Required sudo for all plugin config updates (`PUT`), saved secrets before applying config,
    reloaded running plugins on secret-only updates, and enforced `SECRET_REENTRY_REQUIRED` when a
    `secretTarget` field changes while its secret is stored without re-entry.
  - Enforced `Origin` checks on mutating runtime admin routes and computed `GET /admin/ops`
    status using the shared health check.
  - Added PostgreSQL pool/client `error` listeners, logged pg-boss job failures and Redis/cache/rate
    fallbacks, made pg-boss start retryable, redacted SQL parameter values from error logs, and
    restricted cross-origin redirect headers to a safe allowlist.
  - Hardened migration SQL scanning to split statements identically to the runner and flag `DO`,
    function bodies, and unrecognized statements for confirmation; reserved host config IDs
    (`storage`, `plugin-safety`); used random keyring IDs on generation.
  - Removed legacy Pluxel local storage layouts (`pluxel-local`, `pluxel-storage-local`),
    `S3_BUCKETS`, `PLUXUM_STORAGE_LEGACY_*`, `legacyExtId`, and unused test-only exports/params.
  - Fixed missing `./web/pages` entry in `publishConfig.exports`.
- **SDK (`@pluxum/sdk`)**:
  - Added optional `secretTarget` to `UiMeta`.
  - Fixed `extractPluginMetadataFromSource` when `@pluxum/sdk` is imported across multiple
    statements (e.g. value and `import type`).
  - Removed `ctx.jobs.at`, `legacyExtId`, and unused web exports (`commands`, `hotkeys`,
    `admin.pages`, `WebPluginProvider`, `WebPluginContext`, `useForum`, `usePluginConfig`,
    `PluginSlot`).
- **Domain & UI (`@pluxum/domain`, `@pluxum/ui`)**:
  - Added the error texts `messages.blocked` and `request.too_large`, and `renameNoticeActor`;
    removed `placeholderKindOf`.
  - Updated shared types and admin UI support accompanying the runtime and plugin fixes.
