---
packages:
  '@pluxum/domain':
    type: minor
  '@pluxum/runtime':
    type: minor
  '@pluxum/ui':
    type: minor
---

## Install from a plugin's page in the market

`GET /admin/plugin-market/:id` returns one plugin of the market that `PLUXUM_MARKET_URL` names.
It and the search now say which version is installed (`installedVersion`) and whether the market has a
newer one (`upgrade`). `readMarketPlugin` is exported.

Links a market sends are dropped unless they are `http` or `https`, and an answer with an invalid
version is refused.

`market.outdated`, `market.range_invalid` and the rate limit for reports have their own error
messages in every language. `Timestamp` calls something made seconds ago "just now" instead of placing
it in the future.
