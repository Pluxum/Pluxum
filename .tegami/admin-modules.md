---
packages:
  '@pluxum/runtime':
    type: minor
  '@pluxum/sdk':
    type: minor
---

## One page per module, and sudo only for sensitive changes

The admin area lists every module in the sidebar, in groups admins can drag into their own order, each
with a status light and a page of its own with one switch and its settings.

Verifying again (sudo) is now asked only for changes that need it: secrets, server addresses, sign-in
settings, admins, installed plugins' config, and switching off accounts, moderation or federation.

Plugin API 1.3.0 adds what the pages read from a plugin: `sudo` in the definition and the `sudo`,
`moduleSwitch`, `requires` and `boards` config hints, plus `this.ctx.onBeforeDisable` to refuse being
switched off.
