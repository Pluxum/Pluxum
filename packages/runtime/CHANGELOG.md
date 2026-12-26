## @pluxum/runtime@1.0.0-alpha.0 (alpha)

### Pluxum 1.0 Alpha

First public self-hosting pre-release of Pluxum v2:

- Single-process forum server (`apps/web` + `@pluxum/runtime` + built-in plugins) ready to deploy with `compose.yaml` (PostgreSQL 19, Valkey, optional Caddy HTTPS).
- Static plugin registry integration (`https://registry.pluxum.dev`) with Ed25519-signed safety lists and in-admin plugin review/installation.
- Per-module admin console with draggable sidebar grouping, status indicators, and scoped sudo checks; MCP `search_threads` decoupled from composer similar-thread suggestions.
- Mobile interaction polish: low-contrast touch reactions, compact narrow-screen reaction controls, and `CloseWatcher` back-to-close support on sheets, lightbox, and command palette.

## @pluxum/runtime@0.6.0

### One page per module, and sudo only for sensitive changes

The admin area lists every module in the sidebar, in groups admins can drag into their own order, each
with a status light and a page of its own with one switch and its settings.

Verifying again (sudo) is now asked only for changes that need it: secrets, server addresses, sign-in
settings, admins, installed plugins' config, and switching off accounts, moderation or federation.

Plugin API 1.3.0 adds what the pages read from a plugin: `sudo` in the definition and the `sudo`,
`moduleSwitch`, `requires` and `boards` config hints, plus `this.ctx.onBeforeDisable` to refuse being
switched off.

## @pluxum/runtime@0.5.0

### Switch plugin market to static registry

`searchMarket` and `readMarketPlugin` now consume static registry artifacts (`/index.json` with
in-memory caching + ETag revalidation and local search/pagination, and `/plugins/<id>.json` with
embedded README). `parseSafetyListEnv` and the host market settings now default to the official
`https://registry.pluxum.dev` registry and built-in public keys (`reg-2026-1`, `spare-2026-1`),
with support for custom overrides or explicit `none`/`off` opt-out. The legacy in-process
`@pluxum/market` server plugin and `PLUXUM_MARKET_SERVER` split have been removed.

## @pluxum/runtime@0.4.0

### Reliability, security hardening, and plugin management fixes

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

### Install from a plugin's page in the market

`GET /admin/plugin-market/:id` returns one plugin of the market that `PLUXUM_MARKET_URL` names.
It and the search now say which version is installed (`installedVersion`) and whether the market has a
newer one (`upgrade`). `readMarketPlugin` is exported.

Links a market sends are dropped unless they are `http` or `https`, and an answer with an invalid
version is refused.

`market.outdated`, `market.range_invalid` and the rate limit for reports have their own error
messages in every language. `Timestamp` calls something made seconds ago "just now" instead of placing
it in the future.

## @pluxum/runtime@0.3.0

### Recalled plugins and changed origins

`PLUGIN_API_VERSION` is now `1.1.0`, and its rule is written down: something new to build on moves the
minor, a breaking change moves the major. A plugin that fills `post.reactions` can ask for
`"engine": "^1.1.0"`, and older hosts refuse to install it.

A host can follow a market's signed safety list (`PLUXUM_SAFETY_LIST_URL` and
`PLUXUM_SAFETY_LIST_KEYS`). Recalled versions cannot be installed, and an installed plugin recalled as
malicious is stopped while its data stays. Without the two variables nothing changes.

`PLUXUM_MARKET_URL` names a plugin market that admins can search on the install page.
`signSafetyList` and `generateSafetyListKey` are what a market signs its list with.

An upgrade that lost its provenance, or that comes from another npm publisher or repository than the
installed version, now needs an explicit confirmation.

## @pluxum/runtime@0.1.0

### First release on npm

The packages for writing Pluxum plugins are published as `@pluxum/*`, all on one
version.

Start from `@pluxum/sdk`: it has `definePlugin`, `pluginSchema` and
`createPluginPackageConfig`, which builds the server entry, browser bundle, styles
and translations of a plugin package. `@pluxum/domain` has the shared types and
contracts, and `@pluxum/ui` the interface components.

`@pluxum/runtime` is the plugin runtime of the Pluxum host. It installs plugins
from npm after a review in the admin panel, loads their frontends, and can roll
back to an earlier version.

The built-in forum plugins ship with Pluxum and are not published separately.
