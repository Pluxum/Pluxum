---
packages:
  '@pluxum/domain': minor
  '@pluxum/sdk': patch
  '@pluxum/ui': patch
---

## Site owners choose who draws a component

When several extensions replace the same host component, the site owner now picks one on
the plugins page, or keeps the built-in one. `MetaDto` lists the choices as `replacements`.

## `@pluxum/domain` is MIT

All packages a plugin imports are now under the MIT license, and each one ships its license
text.
