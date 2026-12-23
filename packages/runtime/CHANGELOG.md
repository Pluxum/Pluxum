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
