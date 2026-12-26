# Deploying Pluxum

Pluxum ships as a single image (`ghcr.io/pluxum/pluxum`) combining React Router SSR, the Hono API,
and the built-in plugin runtime in one Node process, run alongside PostgreSQL and Valkey from one
compose file.

You need a Linux machine with Docker Compose and a domain. People sign up with email and password
out of the box; an OpenID Connect provider (Zitadel, Keycloak, Authentik, Auth0, …) is optional.

## 1. Configure

```sh
mkdir pluxum && cd pluxum
curl -fsSLO https://raw.githubusercontent.com/Pluxum/pluxum/main/compose.yaml
curl -fsSL https://raw.githubusercontent.com/Pluxum/pluxum/main/.env.example -o .env
```

Fill in `.env`:

- `PLUXUM_DOMAIN`: the forum's domain. HTTPS is required (sign-in cookies are `Secure`).
- `POSTGRES_PASSWORD`: any long random string (`openssl rand -hex 24`).
- `FORUM_ADMIN_SUBJECTS` (optional): comma-separated OIDC provider user IDs (`sub` claim) that
  receive the admin role when they sign in.
- Optional S3-compatible storage (`PLUXUM_STORAGE_S3_ENDPOINT`, `PLUXUM_STORAGE_S3_ACCESS_KEY_ID`,
  `PLUXUM_STORAGE_S3_SECRET_ACCESS_KEY`, `PLUXUM_STORAGE_S3_REGION`); leave empty to store uploads
  on local disk inside the `pluxum-data` volume (`/data/storage`).
- Plugin registry (`PLUXUM_MARKET_URL`, optional): defaults to `https://registry.pluxum.dev`, so
  admins can browse plugins in `/admin/market` and install from a plugin's page out of the box.
  Installs still download directly from npm, and nothing runs before the admin confirms the review.
  Set to another registry URL to override, or `none` to disable. Set `PLUXUM_PUBLIC_MARKET=true`
  to also expose a public read-only `/market` directory to all visitors (reads the same registry).
- Plugin safety list (`PLUXUM_SAFETY_LIST_URL`, `PLUXUM_SAFETY_LIST_KEYS`, optional): defaults to
  the official signed list at `https://registry.pluxum.dev/safety-list.jws` verified against the
  built-in official keys. See [below](#plugin-safety-list).

## 2. Start

With the bundled Caddy obtaining a certificate (ports 80 and 443 free, DNS pointing at this machine):

```sh
docker compose --profile caddy up -d
```

Or behind a reverse proxy you already run: `docker compose up -d`, then proxy `PLUXUM_DOMAIN` to
`127.0.0.1:3000` (`PLUXUM_HTTP_BIND` / `PLUXUM_HTTP_PORT` change that; for a proxy in another
container set `PLUXUM_HTTP_BIND=0.0.0.0` or attach `pluxum` to its network). Pass the original
`Host` and use HTTPS to the browser.

The first start creates the database schemas and runs plugin migrations; `docker compose logs -f pluxum`
shows progress.

## 3. Admin (`/admin`)

Site administration lives at `https://<PLUXUM_DOMAIN>/admin` inside the forum itself (requires the
`admin.access` permission, granted to the built-in admin role):

- **Site & categories** (`/admin/site`, `/admin/categories/*`): site name, tagline, brand assets,
  footer, and categories.
- **Users & roles** (`/admin/users`, `/admin/roles/*`, `/admin/check`): user accounts, role
  assignments, permissions, and effective permission inspection.
- **Modules & secrets** (`/admin/plugins/<id>`, each module listed in the admin sidebar, in groups
  admins can arrange): switch the module on or off, edit its config, and set encrypted secrets
  directly from the form (for example SMTP password in `mail`, OIDC client secret in `auth`, and LLM
  API key in `agents`). Sensitive changes (secrets, server addresses, sign-in, admins, installed
  plugins' config, switching off accounts, moderation or federation) ask for a fresh sudo check, and
  changing a field that targets a stored secret (such as SMTP host, OIDC issuer, or LLM base URL)
  requires re-entering that secret so credentials are never silently sent to a new endpoint.
- **Operations** (`/admin/ops`): maintenance actions, which plugin draws a replaceable component, and
  the safety list.

Runtime configuration and encrypted plugin secrets (`pluxum.config`, `pluxum.secrets`) are stored
in PostgreSQL; secrets are envelope-encrypted with X25519 JWE using the keyring file at
`PLUXUM_SECRET_KEY_FILE` (default `/data/secret-keyring.json`, auto-generated on first boot if
absent).

### Plugin safety list

Pluxum follows the official signed safety list at `https://registry.pluxum.dev/safety-list.jws` by
default, verified against the built-in Ed25519 public keys (online signing key + offline spare key).
To use a different registry, set both `PLUXUM_SAFETY_LIST_URL` and `PLUXUM_SAFETY_LIST_KEYS`
(`<key id>:<base64url>` separated by commas). To disable recalls explicitly, set
`PLUXUM_SAFETY_LIST_URL=none`.

Pluxum downloads the list at startup and every six hours and compares it with the installed plugins
itself; it never tells the registry what is installed. When the registry is unreachable, the last
list stays in use. A recalled version can no longer be installed. An installed plugin recalled as
malicious is stopped and its data kept, unless an admin turned that off in `/admin/ops`. It had
access to the whole site while it ran: restart Pluxum afterwards and change the database password and
the other secrets.

### Self-hosting a plugin registry

The official registry is maintained separately in [`Pluxum/registry`](https://github.com/Pluxum/registry),
which builds static `index.json`, `plugins/<id>.json`, and `safety-list.jws` files via GitHub
Actions with no long-running backend. To run your own registry, fork `Pluxum/registry`, generate
signing keys (`node scripts/safety-list-key.mjs <kid>`), and point `PLUXUM_MARKET_URL`,
`PLUXUM_SAFETY_LIST_URL`, and `PLUXUM_SAFETY_LIST_KEYS` at your deployment.

## Data and backups

| Store / Volume  | Contents                                                                                          |
| --------------- | ------------------------------------------------------------------------------------------------- |
| `postgres-data` | Forum data, `pluxum.config`, encrypted `pluxum.secrets`, jobs                                     |
| `pluxum-data`   | Local attachments (`/data/storage`), X25519 keyring file, and installed plugins (`/data/plugins`) |
| `valkey-data`   | Sign-in sessions (losing it only signs everyone out)                                              |

Back up `postgres-data` (`docker compose exec postgres pg_dump -U pluxum pluxum > pluxum.sql`) and
keep a separate backup of the keyring file (`PLUXUM_SECRET_KEY_FILE`): encrypted rows in
`pluxum.secrets` cannot be decrypted without the matching private key.

## Upgrade

```sh
docker compose pull && docker compose up -d
```

Image tags are published to `ghcr.io/pluxum/pluxum`:

- `latest`, `<x.y.z>` (and `<x.y>` for stable releases): built by `images.yml` when the `Release`
  workflow publishes a `pluxum@<version>` release tag.
- `edge`: built when `images.yml` is dispatched manually from `main`.

The image bakes `PLUXUM_VERSION` in at build time (release builds carry `<version>`, manual `edge`
builds carry `edge`), which `/admin/ops` and overview display. Pin a release with `PLUXUM_VERSION`
in `.env` instead of `latest` to upgrade deliberately.

### Upgrading PostgreSQL (17 to 19)

Official PostgreSQL 18+ images changed the data volume mount from `/var/lib/postgresql/data` to
`/var/lib/postgresql` (PostgreSQL 19 stores its cluster under `/var/lib/postgresql/19/docker`),
and PostgreSQL 19 cannot open a PostgreSQL 17 data directory in place. For existing PostgreSQL 17
deployments, dump and restore into a fresh PostgreSQL 19 volume:

1. Stop `pluxum` while keeping PostgreSQL 17 running:

   ```sh
   docker compose stop pluxum
   ```

2. Dump the cluster roles and the database (and also back up `pluxum-data` / your keyring file per
   the backup section above). `pg_dump` leaves out roles; use `-T` so no TTY mangles the output:

   ```sh
   docker compose exec -T postgres pg_dumpall -U pluxum --roles-only --no-role-passwords > pluxum-pg17-roles.sql
   docker compose exec -T postgres pg_dump -U pluxum pluxum > pluxum-pg17.sql
   ```

3. Check that the dump finished (the last lines must include `PostgreSQL database dump complete`).
   Only then stop the stack and remove the old PostgreSQL 17 volume, as this deletes the old cluster
   for good:

   ```sh
   tail -n 3 pluxum-pg17.sql
   docker compose down && docker volume rm pluxum_postgres-data
   ```

4. Pull or update `compose.yaml` (`postgres:19.0-alpine` with `postgres-data:/var/lib/postgresql`) and
   start PostgreSQL 19:

   ```sh
   docker compose up -d postgres
   ```

5. Restore the roles, then the dump, then refresh planner statistics. The roles step reports that
   role `pluxum` already exists; that error is expected and harmless:

   ```sh
   docker compose exec -T postgres psql -U pluxum -d pluxum < pluxum-pg17-roles.sql
   docker compose exec -T postgres psql -U pluxum -d pluxum -v ON_ERROR_STOP=1 < pluxum-pg17.sql
   docker compose exec postgres psql -U pluxum -d pluxum -c "ANALYZE;"
   ```

6. Start the rest of the stack (add `--profile caddy` if using bundled Caddy):

   ```sh
   docker compose up -d
   ```

## Building the image yourself

```sh
docker build -t ghcr.io/pluxum/pluxum:local .
```

Then set `PLUXUM_VERSION=local` in `.env`.
