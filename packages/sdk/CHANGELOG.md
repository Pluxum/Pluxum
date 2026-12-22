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
