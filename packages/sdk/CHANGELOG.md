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
