<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/lockup-on-dark.svg">
    <img src="docs/brand/lockup-on-light.svg" alt="Pluxum" height="64">
  </picture>
</h1>

A plugin-first forum powered by the Pluxum runtime, Hono, and React Router 8 in a single Node process.

- **Threads and notes**: categories with topic threads, a short-note stream, replies inside a floor, pinning, locking and moving.
- **Reading and writing**: Markdown or a rich-text editor, drafts that follow you across devices, edit history, full-text search (Chinese word segmentation), Atom feeds, a command palette, themes, and a layout that works on phones.
- **Accounts**: email and password sign-up out of the box, or any OpenID Connect provider; roles (member, moderator, admin), avatars and attachments.
- **Community**: private messages and small group chats, reactions, follows, mentions, accepted answers, in-app, email and browser push notifications, reports, bounties, and ActivityPub. Installable as an app.
- **Administration**: `/admin` inside the forum for brand, categories, users, and permissions.
- **Two languages**: Chinese and English. Times follow the visitor's own time zone.

## Layout

| Path                         | Role                                                                                                                        |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `apps/web/`                  | Single-process forum app: React Router SSR, HeroUI, Hono API ingress, and `PluxumRuntime` boot.                             |
| `packages/domain/`           | Shared forum types, rules, admin contracts, and error keys.                                                                 |
| `packages/sdk/`              | Plugin authoring SDK (`definePlugin`, `pluginSchema`), tsdown metadata plugin, and Oxlint isolation rules.                  |
| `packages/runtime/`          | `@pluxum/runtime`: plugin loader, lifecycle, migrations, config/secrets, jobs, cache/rates, storage, HTTP.                  |
| `packages/ui/`               | Shared UI primitives (`@pluxum/ui`).                                                                                        |
| `plugins/`                   | Built-in forum feature plugins (`core` with the API, sign-in and footer, `posts`, `search`, `media`, `integrations`, etc.). |
| `compose.dev.yaml`           | Local PostgreSQL 19 (`pluxum-postgres` on `127.0.0.1:5433`) and Valkey (`pluxum-valkey` on `127.0.0.1:6380`).               |
| `compose.yaml`, `Dockerfile` | Single-image production stack. See [docs/deploy.md](docs/deploy.md).                                                        |

## Develop

```sh
mise trust && mise install
docker compose -f compose.dev.yaml up -d
pnpm install
pnpm dev              # single-process dev server (`apps/web`, :3000)
pnpm run verify       # governance, lint, types, production builds, tests
```

The toolchain is plain Vite 8, Vitest, tsdown, Oxlint and Oxfmt, driven by the root `package.json` scripts; `pnpm -r` builds packages in dependency order.

`REDIS_CONNECTIONS` in `mise.toml` configures Valkey connections. `FORUM_TEST_REDIS_URL` enables live Redis tests, which use databases 13–15 (the forum uses 0–2). Local development uses embedded PGlite by default (`apps/web/.pluxum-data`), or native PostgreSQL 19 from `compose.dev.yaml` when `DATABASE_URL = "postgres://pluxum:pluxum@127.0.0.1:5433/pluxum"` is set in `mise.local.toml`. Machine-local public origins go in `mise.local.toml` (`FORUM_WEB_PUBLIC_ORIGIN`).

### Tests

Run a package's tests from its own folder with `pnpm test` (after `pnpm run build` at the root, since tests load their dependencies' `dist`), or run `pnpm run verify` for workspace governance checks, `pnpm run check` (Oxfmt + Oxlint with type checking), the production build and all package tests.

### Languages

The frontend is translated with Lingui: Chinese is the source, English the translation. API errors and notification titles are sent as keys and worded by the frontend. Adding a string, a language or an error key: [docs/i18n.md](docs/i18n.md).

## Deploy

Prebuilt single image and one compose file (PostgreSQL, Valkey, Pluxum, optional Caddy): [docs/deploy.md](docs/deploy.md).

## Further reading

- Frontend strings, errors and languages: [docs/i18n.md](docs/i18n.md)
- Coding agents: [AGENTS.md](./AGENTS.md)
