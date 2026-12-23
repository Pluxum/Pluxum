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

## Recalled plugins and changed origins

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
