## @pluxum/domain@0.2.0

### Site owners choose who draws a component

When several extensions replace the same host component, the site owner now picks one on
the plugins page, or keeps the built-in one. `MetaDto` lists the choices as `replacements`.

### `@pluxum/domain` is MIT

All packages a plugin imports are now under the MIT license, and each one ships its license
text.

## @pluxum/domain@0.1.0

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
