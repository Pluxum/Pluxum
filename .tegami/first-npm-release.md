---
packages:
  '@pluxum/core': minor
  '@pluxum/domain': minor
  '@pluxum/integrations': minor
  '@pluxum/media': minor
  '@pluxum/moderation': minor
  '@pluxum/modes': minor
  '@pluxum/notifications': minor
  '@pluxum/posts': minor
  '@pluxum/runtime': minor
  '@pluxum/sdk': minor
  '@pluxum/search': minor
  '@pluxum/social': minor
  '@pluxum/ui': minor
---

## First release on npm

The Pluxum packages are published as `@pluxum/*`, all on one version.

To write a plugin, start from `@pluxum/sdk`: it has `definePlugin`, `pluginSchema`
and `createPluginPackageConfig`, which builds the server entry, browser bundle,
styles and translations of a plugin package. `@pluxum/domain` has the shared
types and contracts, and `@pluxum/ui` the interface components.

`@pluxum/runtime` is the plugin runtime of the Pluxum host. It installs plugins
from npm after a review in the admin panel, loads their frontends, and can roll
back to an earlier version. The remaining packages are the built-in forum plugins.
