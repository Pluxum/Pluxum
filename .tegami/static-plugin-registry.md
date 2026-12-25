---
packages:
  '@pluxum/runtime':
    type: minor
---

## Switch plugin market to static registry

`searchMarket` and `readMarketPlugin` now consume static registry artifacts (`/index.json` with
in-memory caching + ETag revalidation and local search/pagination, and `/plugins/<id>.json` with
embedded README). `parseSafetyListEnv` and the host market settings now default to the official
`https://registry.pluxum.dev` registry and built-in public keys (`reg-2026-1`, `spare-2026-1`),
with support for custom overrides or explicit `none`/`off` opt-out. The legacy in-process
`@pluxum/market` server plugin and `PLUXUM_MARKET_SERVER` split have been removed.
