---
packages:
  '@pluxum/sdk': minor
---

## Types for the forum's services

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
