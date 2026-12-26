# Deploying Pluxum

Pluxum runs as a single Docker image (`ghcr.io/pluxum/pluxum`) combining React Router SSR, the Hono
API, and the plugin runtime in one Node process, alongside PostgreSQL and Valkey.

**Requirements:** a Linux host with Docker Compose and a domain (HTTPS is required because sign-in
cookies are `Secure`). Email/password sign-up works out of the box; OIDC (Zitadel, Keycloak,
Authentik, Auth0, …) is optional.

## 1. Configure

```sh
mkdir pluxum && cd pluxum
curl -fsSLO https://raw.githubusercontent.com/Pluxum/pluxum/main/compose.yaml
curl -fsSL https://raw.githubusercontent.com/Pluxum/pluxum/main/.env.example -o .env
```

Edit `.env`:

| Variable                                            | Required | Purpose                                                                                                                                                                                   |
| --------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PLUXUM_DOMAIN`                                     | Yes      | Public domain for the forum (HTTPS required).                                                                                                                                             |
| `POSTGRES_PASSWORD`                                 | Yes      | Random password for PostgreSQL (`openssl rand -hex 24`).                                                                                                                                  |
| `FORUM_ADMIN_SUBJECTS`                              | No       | Comma-separated OIDC `sub` IDs granted the admin role on sign-in.                                                                                                                         |
| `PLUXUM_STORAGE_S3_*`                               | No       | S3-compatible upload storage (`ENDPOINT`, `ACCESS_KEY_ID`, `SECRET_ACCESS_KEY`, `REGION`). Omit to use local disk (`/data/storage`). See [docs/s3-legacy-compat.md](s3-legacy-compat.md). |
| `PLUXUM_MARKET_URL`                                 | No       | Plugin registry URL. Defaults to `https://registry.pluxum.dev`; set `none` to disable. Installs still download directly from npm after admin review.                                      |
| `PLUXUM_PUBLIC_MARKET`                              | No       | Set `true` to expose a public read-only `/market` catalogue to all visitors.                                                                                                              |
| `PLUXUM_SAFETY_LIST_URL`, `PLUXUM_SAFETY_LIST_KEYS` | No       | Override or disable the signed safety list (see [Plugin safety list](#plugin-safety-list)).                                                                                               |

## 2. Start

**With bundled Caddy** (ports 80/443 free, DNS pointing here):

```sh
docker compose --profile caddy up -d
```

**Behind your own reverse proxy:** run `docker compose up -d` and proxy `PLUXUM_DOMAIN` over HTTPS
to `127.0.0.1:3000`, preserving the `Host` header. Adjust `PLUXUM_HTTP_BIND` / `PLUXUM_HTTP_PORT`
(or attach `pluxum` to your proxy's Docker network) if the proxy runs in another container.

First boot creates schemas and runs plugin migrations. Watch progress with:

```sh
docker compose logs -f pluxum
```

## 3. Admin (`/admin`)

Administration lives inside the forum at `https://<PLUXUM_DOMAIN>/admin` (requires `admin.access`):

- **Site & boards** (`/admin/site`, `/admin/boards/*`): site name, tagline, branding, footer, and
  boards.
- **Users & roles** (`/admin/users`, `/admin/roles/*`, `/admin/check`): accounts, roles,
  permissions, and effective-permission checks.
- **Modules & secrets** (`/admin/plugins/<id>`, grouped in the sidebar): toggle modules, edit
  config, and store secrets (SMTP password in `mail`, OIDC client secret in `auth`, LLM API key in
  `agents`, etc.).
- **Operations** (`/admin/ops`): maintenance tasks, replaceable-component selection, and the safety
  list.

**Secrets & sudo:** Config and encrypted secrets live in PostgreSQL (`pluxum.config`,
`pluxum.secrets`). Secrets are envelope-encrypted (X25519 JWE) using `PLUXUM_SECRET_KEY_FILE`
(default `/data/secret-keyring.json`, auto-generated on first boot). Sensitive changes require a
fresh sudo check, and changing an endpoint tied to a secret (SMTP host, OIDC issuer, LLM base URL)
requires re-entering that secret so credentials are never sent to a new host silently.

### Plugin safety list

By default Pluxum polls `https://registry.pluxum.dev/safety-list.jws` at startup and every 6 hours,
verified against built-in Ed25519 keys (online + offline spare). All checks happen locally—Pluxum
never reports installed plugins—and the last valid list stays active if the registry is unreachable.

- **Custom registry:** set both `PLUXUM_SAFETY_LIST_URL` and `PLUXUM_SAFETY_LIST_KEYS`
  (`<kid>:<base64url>`, comma-separated).
- **Disable recalls:** set `PLUXUM_SAFETY_LIST_URL=none`.
- **Recalled plugins:** blocked versions cannot be installed. An installed plugin marked `malicious`
  is stopped automatically with its data kept (configurable in `/admin/ops`). Because plugins have
  full host access, restart Pluxum and rotate your database password and secrets afterwards.

### Self-hosting a plugin registry

The official registry lives in [`Pluxum/registry`](https://github.com/Pluxum/registry) and publishes
static `index.json`, `plugins/<id>.json`, and `safety-list.jws` files via GitHub Actions with no
backend. Fork it, generate keys with `node scripts/safety-list-key.mjs <kid>`, and point
`PLUXUM_MARKET_URL`, `PLUXUM_SAFETY_LIST_URL`, and `PLUXUM_SAFETY_LIST_KEYS` at your deployment.

## 4. Data & backups

| Volume          | Contents                                                                             |
| --------------- | ------------------------------------------------------------------------------------ |
| `postgres-data` | Forum data, `pluxum.config`, encrypted `pluxum.secrets`, jobs                        |
| `pluxum-data`   | Local uploads (`/data/storage`), X25519 keyring, installed plugins (`/data/plugins`) |
| `valkey-data`   | Sign-in sessions (safe to lose; only signs users out)                                |

Back up PostgreSQL and store `PLUXUM_SECRET_KEY_FILE` **separately**—rows in `pluxum.secrets`
cannot be decrypted without the matching private key:

```sh
docker compose exec -T postgres pg_dump -U pluxum pluxum > pluxum.sql
```

## 5. Upgrade

```sh
docker compose pull && docker compose up -d
```

Image tags on `ghcr.io/pluxum/pluxum`:

- `latest`, `<x.y.z>` (and `<x.y>` for stable releases): published on `pluxum@<version>` tags.
- `edge`: built on manual dispatch from `main`.

Pin `PLUXUM_VERSION` in `.env` to upgrade deliberately (shown in `/admin/overview` and `/admin/ops`).

### Upgrading PostgreSQL (17 → 19)

PostgreSQL 18+ images mount `/var/lib/postgresql` instead of `/var/lib/postgresql/data`, and PG 19
cannot open a PG 17 data directory in place. Migrate via dump and restore:

1. Stop `pluxum` (leave PostgreSQL 17 running):
   ```sh
   docker compose stop pluxum
   ```
2. Dump roles and database (also back up `pluxum-data` and your keyring; `-T` avoids TTY corruption):
   ```sh
   docker compose exec -T postgres pg_dumpall -U pluxum --roles-only --no-role-passwords > pluxum-pg17-roles.sql
   docker compose exec -T postgres pg_dump -U pluxum pluxum > pluxum-pg17.sql
   ```
3. Verify the dump ends with `PostgreSQL database dump complete`, then tear down and delete the old
   volume:
   ```sh
   tail -n 3 pluxum-pg17.sql
   docker compose down && docker volume rm pluxum_postgres-data
   ```
4. Update `compose.yaml` (`postgres:19.0-alpine` with `postgres-data:/var/lib/postgresql`) and start
   PostgreSQL 19:
   ```sh
   docker compose up -d postgres
   ```
5. Restore roles (the `role "pluxum" already exists` notice is expected), restore data, and refresh
   statistics:
   ```sh
   docker compose exec -T postgres psql -U pluxum -d pluxum < pluxum-pg17-roles.sql
   docker compose exec -T postgres psql -U pluxum -d pluxum -v ON_ERROR_STOP=1 < pluxum-pg17.sql
   docker compose exec postgres psql -U pluxum -d pluxum -c "ANALYZE;"
   ```
6. Start the stack (`--profile caddy` if using bundled Caddy):
   ```sh
   docker compose up -d
   ```

## Building locally

```sh
docker build -t ghcr.io/pluxum/pluxum:local .
```

Set `PLUXUM_VERSION=local` in `.env`.
