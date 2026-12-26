<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/lockup-on-dark.svg">
    <img src="docs/brand/lockup-on-light.svg" alt="Pluxum" height="64">
  </picture>
</h1>

> [!WARNING]
> Most of this code was written by AI. It was very confident about it.

A modular, plugin-first forum powered by NodeJS.

## What you get

- **Threads & notes** — Categories, topic threads, short notes, floor replies, pin/lock/move.
- **Writing & reading** — Markdown or rich text, synced drafts, edit history, full-text search (with Chinese segmentation), Atom feeds, command palette, themes, mobile-friendly, installable as an app.
- **Accounts** — Email/password out of the box or any OIDC provider. Roles, avatars, attachments.
- **Social** — DMs, small group chats, reactions, follows, mentions, accepted answers, bounties, reports, ActivityPub, and in-app/email/push notifications.
- **Admin** — Built-in admin panel for branding, categories, users, plugin configuration and permissions.
- **i18n** — Chinese and English, extendable in future ig.

## Self-hosting

One image, one compose file. See [docs/deploy.md](docs/deploy.md).

## Dev

```sh
mise trust && mise install
docker compose -f compose.dev.yaml up -d
pnpm install
pnpm dev
```

Runs on `:3000`. `pnpm run verify` runs the checks CI runs; `pnpm run fix` formats.

## Quality assurance

<img src="docs/works-on-my-machine.jpg" alt="Works on my machine" width="180">

## More

- [AGENTS.md](./AGENTS.md) — Architecture, toolchain, and rules
- [docs/deploy.md](docs/deploy.md) — Deployment & backups
- [docs/i18n.md](docs/i18n.md) — Strings, errors, and languages
- [docs/plugins.md](docs/plugins.md) — Writing plugins
