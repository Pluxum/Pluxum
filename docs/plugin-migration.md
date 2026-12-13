# Migrating a plugin from Pluxel to the Pluxum runtime

Recipe for one feature plugin under `plugins/*`. `plugins/posts` is the finished example to copy from;
`plugins/core`, `plugins/auth` and `plugins/api` are the built-ins it depends on. Design background:
`PLUXUM_PLATFORM_PLAN.md` §3, §5, §7, §8 and §14.2. Where the plan and the code differ, follow the code.

**Done means:** no `@pluxel/*` import left in the plugin; same HTTP paths, ext IDs, config keys, secret
keys and table structure as before; registered in `apps/web`; tests, `tsc` and `vp check` pass.

## Steps

1. Read `src/` end to end. List what it registers, what it exposes to other plugins
   (`rg "Forum<Name>Plugin" plugins host`), its timers, vault keys, `configs.onUpdate` and `workbench.ts`.
2. Rewrite the package files (below), then run `vp install`.
3. Move `database.ts`, generate `migrations/0000_baseline.sql`, verify it.
4. Move config, plugin class, features and schemas; delete `workbench.ts` / `workbench.md`.
5. Rewrite the tests.
6. Register it in `apps/web`.
7. Run the checks, commit.

A fresh worktree may need the local Pluxel overlay before `vp install` works (`@pluxel/*` versions that are
not on npm): copy `.pnpmfile.cjs` and `.pluxel/` from a checkout that already installs. Both are
gitignored. Commit only the importers your plugin and `apps/web` changed in `pnpm-lock.yaml`.

## Package files

| File               | What it becomes                                                                         |
| ------------------ | --------------------------------------------------------------------------------------- |
| `package.json`     | copy `plugins/posts/package.json`; set name, description, deps, `pluxum` block          |
| `tsconfig.json`    | copy from `plugins/posts` (`experimentalDecorators: false`)                             |
| `vite.config.ts`   | copy from `plugins/posts` (`compile` is `vp pack`, not `pluxel build`)                  |
| `vitest.config.ts` | copy from `plugins/posts` (plain `defineConfig` from `vitest/config`)                   |
| `tsdown.config.ts` | copy from `plugins/posts`; list your `@pluxum/*` and other shared deps in `neverBundle` |

`package.json` points `exports` at `./src/index.ts` under `development`/`types` and at `dist` otherwise,
ships `migrations`, and declares:

```json
"pluxum": { "id": "posts", "engine": "^1.0.0", "inject": ["forum", "api"], "provides": "posts" }
```

Dependencies: `@pluxum/sdk`, `better-result`, `drizzle-orm`, `zod` from the catalogs, plus the `@pluxum/*`
packages you import. `@pluxum/runtime` (and `@pluxum/auth` if the tests stand in for it) are dev
dependencies. `legacyExtId` holds a single ID and is optional; posts serves seven and omits it. What
keeps URLs working is the `extId` strings in the code: do not change them.

## Plugin class

```ts
// before
@Plugin({ displayName: 'Pluxum Trust' })
export class ForumTrustPlugin extends BasePlugin {
	private readonly config = this.configs.use(ForumTrustConfig)
	constructor(
		private readonly core: ForumCorePlugin,
		private readonly posts: ForumPostsPlugin,
	) {
		super()
	}
	protected override async init(): Promise<void> {
		const off = this.posts.registerReactionListener((event) => this.onReaction(event))
		this.ctx.effects.defer(off)
	}
	score(userId: string) {}
}

// after
export class ForumTrustPlugin extends definePlugin({
	id: 'trust',
	inject: ['forum', 'posts'], // service names, not classes
	provides: 'trust',
	config: ForumTrustConfig,
	database: trustTables,
}) {
	override setup(): TrustApi {
		// this.forum, this.posts, this.ctx.config, this.ctx.db, this.ctx.log
		this.posts.registerReactionListener((event) => this.onReaction(event)) // withdrawn on stop
		return { score: (userId) => this.score(userId) }
	}
}
export default ForumTrustPlugin

export type TrustApi = Readonly<{ score(userId: string): Promise<number> }>
declare module '@pluxum/sdk' {
	interface Services {
		trust: TrustApi
	}
}
```

- Service names: `forum` (core), `auth`, `api`, `posts`. `optional: [...]` leaves the property unset when
  nothing provides it. A plugin that provides nothing has `setup(): void` and no `provides`.
- `setup()` returns a plain object of exactly what others may call, not `this`.
- **Registrations are withdrawn for you.** Any injected service method named `register*` that returns
  a disposer is bound to your plugin and runs when it stops (at most once, so an extra
  `ctx.onDispose(...)` is harmless). `ctx.jobs` also cleans up by itself. Everything else you start
  (timers, sockets, `ingress.mount`) goes through `this.ctx.onDispose(...)`. Disposers run in reverse
  order on stop. A service you provide should name its subscribe methods `register*` and return a
  disposer, so consumers get this behaviour.
- TypeScript only sees `Services['x']` if the providing package is part of the compilation. In a
  dependent, write `import type { PostsApi } from '@pluxum/posts'` somewhere you use the type. A bare
  `import type {} from '...'` is deleted by `vp check --fix`.
- Consume other plugins through the injected service only; never their classes or private members.
- Larger plugins: keep feature classes and give them a small host object, as in
  `plugins/posts/src/features/feature.ts`.

## Mappings

| Pluxel                                             | Pluxum                                                           |
| -------------------------------------------------- | ---------------------------------------------------------------- |
| `this.ctx.effects.defer(fn)`                       | `this.ctx.onDispose(fn)`                                         |
| `this.ctx.logger`                                  | `this.ctx.log`                                                   |
| `@pluxel/core/better-result`                       | `better-result`                                                  |
| `this.ctx.service(Pg).use(Db)`                     | `database:` in `definePlugin`, then `this.ctx.db`                |
| `this.database.read((db) => q(db))`                | `await q(this.ctx.db)`                                           |
| `this.database.transaction(fn)`                    | `this.ctx.db.transaction(fn)`; drop it around a single statement |
| `this.ctx.vault.kv()`                              | `this.ctx.secrets`                                               |
| `setInterval` / `clearInterval`                    | `this.ctx.jobs.memoryEvery` or `.every`                          |
| S3 / redis / rates plugins from `@pluxel/plugin-*` | `ctx.storage`, `ctx.cache`, `ctx.rates`, `ctx.redis`             |
| `fetch` to other sites                             | `ctx.http.fetch`                                                 |
| `this.configs.use(Schema)`                         | `config: Schema`, read `this.ctx.config`                         |
| `this.configs.onUpdate(...)`                       | usually nothing; else `this.ctx.onConfigChange(...)`             |
| TypeBox and Valibot schemas                        | Zod 4                                                            |
| `workbench.ts`, `WorkbenchRef` publish             | deleted                                                          |

### Secrets

```ts
// before
const record = await this.ctx.vault.kv().get(KEY)
const password = record.exists && typeof record.value === 'string' ? record.value : null

// after
const password = await this.ctx.secrets.get(KEY) // string | null; also set(key, value), delete(key)
```

Keep the key names: the data cutover imports secrets under them. Values are plain strings, and there is
no read-only "provided by the environment" flag any more.

### Timers and jobs

```ts
// before
const timer = setInterval(() => void this.tick(), 60_000)
this.ctx.effects.defer(() => clearInterval(timer))

// after: per-process refresh of in-memory state
this.ctx.jobs.memoryEvery('1m', 'refresh', () => this.refresh())

// after: work that must survive restarts (pg-boss on PostgreSQL)
await this.ctx.jobs.every('*/5 * * * *', 'expire-bounties', () => this.expire())
```

`every` also has `at(date, name, handler)` and `work(name, handler)` + `enqueue(name, payload, options)`.
**`every` silently becomes an in-memory timer** unless the interval is a 5-field cron expression, `'<n>m'`
with `n` dividing 60, or `'<n>h'` with `n` dividing 24 and below 24. So `'1d'`, `'24h'` and `'90m'` are not
persistent: write daily work as a cron expression (pg-boss reads it as UTC). Handlers must be safe to
repeat. Tests run on PGlite, where every job is in memory.

### Config

```ts
// before
weight: v.optional(v.pipe(v.number(), v.integer(), f.formMeta({ title: '热度' })), 1)
revive: v.optional(ForumReviveConfig, {})

// after
weight: z.number().int().default(1).meta({ title: '热度' })
revive: ForumReviveConfig.prefault({}).meta({ title: '老帖被顶起' }) // prefault runs nested defaults
```

Other UI hints go in `'x-ui'` (`UiMeta` in `packages/sdk/src/index.ts`; there are no sections). Keep key
names and defaults: the stored config is copied over as is.

A config change **restarts the plugin and its dependents**, unless it registered
`this.ctx.onConfigChange`. With a listener, `this.ctx.config` returns the new value, so do not copy it
into a field; without one, a copy is fine. Old `onUpdate` code that only started and stopped things needs
no replacement: branch on the config in `setup()`.

### Actions and schemas

`this.api.registerExtAction({ extId, action, method, login, input, output, handle })` as before, with Zod
schemas. `z.object` drops unknown keys. Export the types that were exported before:

```ts
export const DraftState = z.object({ key: z.string(), updatedAt: z.string().nullable() })
export type DraftState = z.infer<typeof DraftState>
```

A `GET` input is the query string, so it has only string properties. File downloads use
`this.api.registerExtFile({ extId, read })`. For routes that are neither, inject `ingress` and call
`this.ctx.onDispose(this.ingress.mount(prefix, honoApp))`, as `plugins/auth/src/accounts` does.

### Stored files

`ctx.storage` puts every key under `<plugin id>/`. Before moving a plugin that stores objects, compare that
with where its existing objects are: they need the same final key or a copy step in the cutover.

### Workbench

Delete the page and its `status()` helpers. List in your report every status value and operator action it
had, so they can return in `/admin`. An action that is the only way to do something (set a password, run a
backfill) needs a replacement now: ask before dropping it.

## Database

```ts
// Server-only. Schema only: drizzle-kit loads this file as CommonJS, so no `import.meta` here.
import { pluginSchema } from '@pluxum/sdk'
import { text, uuid } from 'drizzle-orm/pg-core'

export const postsSchema = pluginSchema('posts') // PostgreSQL schema `plugin_posts`
export const drafts = postsSchema.table('drafts', {/* columns, indexes, keys: unchanged */})
export const postsTables = { drafts }
export type PostsTables = typeof postsTables
```

Change `pgTable(` to `postsSchema.table(` and nothing else: column names, types, defaults, index and
constraint names are part of the cutover, which renames the old `pluxel_<slug>_<hash>` schema to
`plugin_<id>` and records your baseline as already applied.

Inside `db.transaction`, query through `tx`, never `this.ctx.db`: PGlite has one connection.

In `index.ts` (not `database.ts`):

```ts
/** `src/` and `dist/` sit at the same depth, so one path serves both. */
export const POSTS_MIGRATIONS_DIR = resolve(import.meta.dirname, '../migrations')
```

### Generate the baseline

drizzle-kit is not a repo dependency, and `vp dlx` cannot resolve `drizzle-orm`. Install both into a
throwaway directory once. drizzle-kit loads the SDK's `dist`, so after `vp install` build that too, then
generate from the plugin directory:

```sh
KIT=$(mktemp -d) && (cd $KIT && echo '{"private":true}' > package.json && pnpm add drizzle-kit@0.31.11 drizzle-orm@0.45.4)
(cd packages/sdk && ./node_modules/.bin/vp pack)
cd plugins/posts
$KIT/node_modules/.bin/drizzle-kit generate --dialect postgresql --schema ./src/database.ts --out migrations --name baseline
rm -r migrations/meta
```

Then edit the first line to `CREATE SCHEMA IF NOT EXISTS "plugin_posts";`: the runner creates the schema
before it runs the file. Keep the `--> statement-breakpoint` markers. Append by hand anything the old SQL
did that `database.ts` cannot express (extensions, functions, triggers). Data-moving `DO` blocks of the old
migrations stay out: production has run them.

Keep the old `drizzle/` directory until the cutover.

### Verify it

```sh
scripts/verify-plugin-baseline.sh posts
```

It applies the old `drizzle/*.sql` and your `migrations/` (through the real runner, twice) to two
throwaway databases on the `pluxum-postgres` container, then diffs `pg_dump --schema-only` of both and of
the plugin's live production schema. Both comparisons must say `identical`; fix `database.ts` or the SQL,
never the diff. It only reads the `pluxum` database; **never write to it**.

Production schemas also carry Pluxel's `pluxel_outbox_*` triggers and grants to a per-plugin role. The
script ignores them; removing them is the cutover's job.

## Register in the web app

1. `apps/web/package.json`: add `"@pluxum/posts": "workspace:*"`, then `vp install`.
2. `apps/web/vite.config.ts`: add `'@pluxum/posts'` to both `WEB_SSR_EXTERNALS` and `BUILT_IN_PLUGINS`
   (production loads the packed `dist`; dev lets Vite transform the source).
3. `apps/web/app/server.ts`, after the plugins it depends on:

```ts
import { ForumPostsPlugin, POSTS_MIGRATIONS_DIR } from '@pluxum/posts'

if (!runtime.getState('posts')) {
	runtime.registerBuiltIn(ForumPostsPlugin, { migrations: POSTS_MIGRATIONS_DIR })
}
```

## Tests

Use `createTestRuntime` from `@pluxum/runtime/testing`: PGlite, temp storage, the real HTTP app. See
`plugins/posts/tests/posts.test.ts`.

```ts
const harness = await createTestRuntime()
harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
harness.register(FakeAuth) // definePlugin({ id: 'auth', provides: 'auth' }); reads an `x-test-user` header
harness.register(ForumApiPlugin)
harness.register(ForumPostsPlugin, { migrations: POSTS_MIGRATIONS_DIR, initialConfig: {} })
await harness.runtime.startAll()

const forum = harness.runtime.getService('forum')
const response = await harness.request('/api/forum/ext/forum-reactions/react', { method: 'POST' })
await harness.close()
```

- Keep few tests, only for what a screenshot cannot show: permissions, consistency, algorithms, timing.
  Drop UI, copy and trivial ones.
- A plugin that fails to start does not fail `startAll()`: check `getService` or
  `harness.runtime.getState(id)` when something answers 404.
- With anonymous threads in a test, core refuses to serve them unless an anonymity policy is registered:
  `forum.registerAnonymityPolicy({ allowsOptIn: () => true, category: () => false })`.
- Fake only the clock: `vi.useFakeTimers({ toFake: ['Date'] })`.

## Checks

```sh
cd plugins/posts && npx vitest run && npx tsc --noEmit   # never `vp run workspace:test`
cd apps/web && npx tsc --noEmit
vp check --fix <changed files>                           # from the repo root; the pre-commit hook runs it
```

- While plugins are unmigrated, a whole-repo `vp check` reports many errors. Compare per directory before
  and after: yours must drop to zero.
- Plugins that depend on yours and are still on Pluxel gain errors (their `ForumXPlugin` import no longer
  has those methods). Name them in your report.
- Plugins pack with `dts: false` (types come from `src`), so `vp pack` works under TypeScript 7.

## Other pitfalls

- A boot check needs a valid `https://` `FORUM_PUBLIC_ORIGIN`. With an `http://` one `auth` fails to start,
  everything behind it is missing and every API path answers 404.
- Plugin start failures are logged at `error`; `GET /api/forum/admin/plugins` (as an admin) also lists
  each plugin's status and error.
- Relative imports in `src` carry their extension (`'./config.ts'`, `'./features/index.ts'`), as in
  sdk, runtime, core and posts.
- Check the dev server too: `cd apps/web && PORT=<free port> npx react-router dev --port <port>` with
  `DATABASE_URL` unset (PGlite under `apps/web/.pluxum-data`), then `curl` a page your plugin touches.
