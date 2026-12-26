## @pluxum/sdk@1.0.0-alpha.0 (alpha)

### Pluxum 1.0 Alpha

First public self-hosting pre-release of Pluxum v2:

- Single-process forum server (`apps/web` + `@pluxum/runtime` + built-in plugins) ready to deploy with `compose.yaml` (PostgreSQL 19, Valkey, optional Caddy HTTPS).
- Static plugin registry integration (`https://registry.pluxum.dev`) with Ed25519-signed safety lists and in-admin plugin review/installation.
- Per-module admin console with draggable sidebar grouping, status indicators, and scoped sudo checks; MCP `search_threads` decoupled from composer similar-thread suggestions.
- Mobile interaction polish: low-contrast touch reactions, compact narrow-screen reaction controls, and `CloseWatcher` back-to-close support on sheets, lightbox, and command palette.

## @pluxum/sdk@0.6.0

### One page per module, and sudo only for sensitive changes

The admin area lists every module in the sidebar, in groups admins can drag into their own order, each
with a status light and a page of its own with one switch and its settings.

Verifying again (sudo) is now asked only for changes that need it: secrets, server addresses, sign-in
settings, admins, installed plugins' config, and switching off accounts, moderation or federation.

Plugin API 1.3.0 adds what the pages read from a plugin: `sudo` in the definition and the `sudo`,
`moduleSwitch`, `requires` and `boards` config hints, plus `this.ctx.onBeforeDisable` to refuse being
switched off.

## @pluxum/sdk@0.5.0

### Plugin pages can use the second column

`aside: true` with the new `SidePanes` component gives a plugin page a list or menu column beside its
main pane, and `panel` lets a page open beside whatever the member is reading (`useSetSidePanel`).
Messages, notifications, moderation, administration, the plugin market and the new `/settings` page
use them. A thread opened from the overview keeps the overview's feed beside it, at `/home/t/:id`.

`SegmentNav` is now a row of underlined words instead of a bordered box. Its choices can be buttons
(`id` and `onSelect`) as well as links, `column` fits it under a side column's head, and `SegmentCount`
shows how many a choice holds.

Every side column can be folded, with the button in its head or with `[`, and each page remembers its
own. A pane's head and the line under it no longer move with the content when another page or item
opens; a head that a plugin draws itself joins in with the class `lg:pane-head`.

## @pluxum/sdk@0.4.0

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

## @pluxum/sdk@0.3.0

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

### A slot for reactions

`post.reactions` holds one-press answers to a post: a like, an emoji with its count. They sit in a
row in the floor's head, before its number, and in a note's card. Mark a reaction nobody has used
with `data-reaction-unused` and a floor shows it only while it is hovered or focused.

The forum's own like moved there from `post.footer`. In a replaced `PostHeader`, `actions` now
includes the reactions and the floor's number, so a replacement no longer draws the number itself.

### Holding a navigation

`useNavigationGuard` asks before a navigation throws something away, and any number of them work on
one page. The browser's back button now closes an open `BottomSheet` before it leaves the page.
`whenPageUnlocks` runs a scroll once a closing sheet or dialog lets the page scroll again.

## @pluxum/sdk@0.2.0

### Site owners choose who draws a component

When several extensions replace the same host component, the site owner now picks one on
the plugins page, or keeps the built-in one. `MetaDto` lists the choices as `replacements`.

### `@pluxum/domain` is MIT

All packages a plugin imports are now under the MIT license, and each one ships its license
text.

### Types for the forum's services

A plugin in its own repository no longer has to declare the `forum` and `api`
services itself. Import `@pluxum/sdk/forum` once and `inject: ['forum', 'api']`
gives `this.forum` and `this.api` their types:

```ts
import type {} from '@pluxum/sdk/forum'
```

The types of what a plugin registers with them, such as `UiSlotContribution`,
`PostHookContribution` and `ExtActionContribution`, are exported from
`@pluxum/sdk` as well.

`createPluginPackageConfig` now returns a type that tsdown's `defineConfig`
accepts, so `tsdown.config.ts` can be typechecked.

## @pluxum/sdk@0.1.0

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
