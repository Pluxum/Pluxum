# Writing a Pluxum plugin

Guide for authoring a built-in plugin under `plugins/*` or an external plugin package.
`plugins/posts` is a complete multi-feature example; `plugins/core` provides the core services
(`forum`, `auth`, `api`).

## Package layout

| File               | Purpose                                                                         |
| ------------------ | ------------------------------------------------------------------------------- |
| `package.json`     | Name, exports (`./src/index.ts` in dev, `dist` in prod), `migrations`, `pluxum` |
| `tsconfig.json`    | TypeScript config (`jsx: "react-jsx"` if shipping `./web`)                      |
| `tsdown.config.ts` | Bundles server (and optional `./web`) with shared deps kept in `neverBundle`    |
| `vitest.config.ts` | Plain `defineConfig` from `vitest/config`                                       |
| `migrations/*.sql` | PostgreSQL migrations scoped to `plugin_<id>`                                   |

Declare the plugin manifest in `package.json`:

```json
"pluxum": { "id": "posts", "engine": "^1.0.0", "inject": ["forum", "api"], "provides": "posts" }
```

- `id` must match `PLUGIN_ID_RE` (lowercase words separated by hyphens). Host-reserved IDs
  (`storage`, `plugin-safety`) are rejected.
- `engine` is the range of plugin API versions (`PLUGIN_API_VERSION` in `@pluxum/sdk`) the plugin
  requires. A new slot, service, hook, or field moves the minor version; a breaking change moves
  the major.
- Dependencies: `@pluxum/sdk`, `better-result`, `drizzle-orm`, `zod`, and any `@pluxum/*` packages
  imported. Keep `@pluxum/runtime` as a dev dependency.
- Note on imports: relative imports inside `src/` carry their file extensions (`'./config.ts'`).

## Plugin class

```ts
export class ForumTrustPlugin extends definePlugin({
	id: 'trust',
	inject: ['forum', 'posts'], // service names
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

- Core services: `forum`, `auth`, `api`, `posts`. `optional: [...]` leaves the property unset when
  nothing provides it. Plugins that provide nothing omit `provides` and return `void` from
  `setup()`.
- `setup()` returns a plain object containing only the public service API, not `this`.
- **Automatic disposal**: any injected service method named `register*` that returns a disposer is
  bound to your plugin and runs when it stops. `ctx.jobs` cleans up automatically too. Register
  everything else (timers, sockets, `ingress.mount`) through `this.ctx.onDispose(...)`. Disposers
  run in reverse order.
- Never import another plugin's internal modules or `database.ts`; depend only on injected services
  and root/`/types` exports. `@pluxum/sdk/oxlint` enforces this boundary.

## Runtime context (`this.ctx`)

- `this.ctx.log`: structured pino logger (SQL parameter values are automatically redacted from error
  logs).
- `this.ctx.db`: Drizzle database handle bound to `plugin_<id>`. Inside `db.transaction`, always
  query through `tx`.
- `this.ctx.secrets`: encrypted KV store (`get(key)`, `set(key, value)`, `delete(key)`).
- `this.ctx.storage`: object storage scoped under `<plugin id>/`.
- `this.ctx.cache`, `this.ctx.rates`, `this.ctx.redis`: cache, sliding-window rate limiter, and
  optional Redis client.
- `this.ctx.http.fetch`: outbound HTTP client with SSRF protection and safe cross-origin redirect
  headers.
- `this.ctx.jobs`:
  - `memoryEvery('1m', 'refresh', fn)`: per-process in-memory timer.
  - `every('*/5 * * * *', 'expire-bounties', fn)`: persistent job via pg-boss on PostgreSQL (falls
    back to memory for non-cron / unsupported intervals or PGlite). Write daily jobs as 5-field cron
    expressions (UTC). Handlers must be idempotent.
  - `work(name, handler)` + `enqueue(name, payload, options)`: background queue jobs.
- `this.ctx.config`: validated Zod 4 configuration.

## Configuration and secrets

Define config with Zod 4 and attach UI hints via `.meta({ title, description, 'x-ui': ... })`
(`UiMeta` in `@pluxum/sdk`):

```ts
export const ExampleConfig = z.object({
	endpoint: z
		.string()
		.default('')
		.meta({ title: 'API endpoint', 'x-ui': { widget: 'url', secretTarget: 'api-key' } }),
	apiKey: z
		.string()
		.optional()
		.meta({ title: 'API key', 'x-ui': { widget: 'password' } }),
})
```

- Password fields declared with `'x-ui': { widget: 'password' }` appear on the module's page
  (`/admin/plugins/<id>`) and are stored encrypted in `pluxum.secrets`.
- Set `'x-ui': { secretTarget: '<secret-key>' }` on any field that controls where a secret is sent
  (e.g. SMTP host, OIDC issuer, LLM base URL). Changing that field while the secret is already stored
  requires re-entering the secret (`422 SECRET_REENTRY_REQUIRED`).
- Secrets are saved before config is applied, and secret-only updates reload running plugins.
- Without `this.ctx.onConfigChange`, a config change restarts the plugin and its running dependents
  (and rolls back cleanly if startup fails). With a listener, read `this.ctx.config` dynamically
  instead of caching it in a field.
- `'x-ui': { moduleSwitch: true }` marks a boolean that is the module's own on/off. It gets no field
  of its own: the switch at the top of the module's page turns it together with the module.
- `'x-ui': { requires: ['<field path>'] }` on a boolean lists booleans that must be on for it; the
  form turns them on and off together. The plugin still has to check this itself.
- `'x-ui': { widget: 'boards' }` picks boards by name. The field holds their slugs, as a list or as
  `a,b` in a string.

### Sudo and switching a module off

Sudo is the admin verifying their identity again. Writing a secret always needs it, and so does any
config change to an installed (not built-in) plugin or to one without a config schema. A built-in
plugin says which of its other changes need it:

```ts
definePlugin({
	id: 'forum-example',
	config: ExampleConfig,
	// Any config change, switching it on, switching it off. Leave out what needs none.
	sudo: { config: true, enable: true, disable: true },
})
```

- `'x-ui': { sudo: true }` asks only when that field changes. A `secretTarget` field asks without
  saying so.
- Switching off a plugin also needs sudo when a plugin it would stop along with it says
  `sudo.disable`.
- `this.ctx.onBeforeDisable(guard)` lets a plugin refuse to be switched off: the guard returns
  `{ code, message }` to refuse (the admin sees it, `409`) or `null` to allow. It also stands when
  the plugin would stop along with one it needs. Uninstalling and safety recalls do not ask.

## Actions and routes

Register HTTP actions with `this.api.registerExtAction({ extId, action, method, login, input, output, handle })`
using Zod schemas. A `GET` input maps to query string parameters (string properties). File downloads
use `this.api.registerExtFile({ extId, read })`. Custom HTTP routes can inject `ingress` and call
`this.ctx.onDispose(this.ingress.mount(prefix, honoApp))`.

## Database and migrations

```ts
// Schema only: drizzle-kit loads this file as CommonJS, so avoid `import.meta`.
import { pluginSchema } from '@pluxum/sdk'
import { uuid } from 'drizzle-orm/pg-core'

export const postsSchema = pluginSchema('posts') // PostgreSQL schema `plugin_posts`
export const drafts = postsSchema.table('drafts', { id: uuid('id').primaryKey() })
export const postsTables = { drafts }
```

In `index.ts`:

```ts
export const POSTS_MIGRATIONS_DIR = resolve(import.meta.dirname, '../migrations')
```

Start each baseline SQL file with `CREATE SCHEMA IF NOT EXISTS "plugin_<id>";` and keep
`--> statement-breakpoint` markers between statements. Verify migrations with `runPluginMigrations`
in Vitest. Note that install review scans SQL using the runner's statement splitter and flags
destructive DDL, `DO` blocks, function bodies, and unrecognized statements for admin confirmation.

## Frontend contributions (`./web`)

A package's `src/web.tsx` exports one `WebPluginSpec` per extension ID using `defineWebPlugins`:

```tsx
export const webPlugins = defineWebPlugins({
	'forum-example': {
		slots: { 'post.footer': ExampleMark },
	},
})
```

### Pages

Declare plugin pages with `WebPluginSpec.pages: [defineWebPluginPage({ path, list, nav, carry, loader, component })]`.

- Loaders run on the server with the in-process forum API (`api.call('/ext/<id>/...')`,
  `api.orThrow`), decoded `params`, `meta`, and the visitor's `i18n`.
- Use `list: true` for thread lists that open threads beside them (`?cpage` tracks the list page).
- For list + detail routes (e.g. `/messages` and `/messages/:id`), use
  `detail: { path: ':id', loader, component }` (not combined with `list`). The host runs both
  loaders together; the page renders `props.renderDetail?.(context)` and manages mobile/desktop
  layout. Combined paths may have at most 4 segments and the detail must not start with `t`.
- For a page with a second column of its own, set `aside: true` and draw the page with `SidePanes`
  from `@pluxum/sdk/web`: `aside` is the column (a list or a menu, always the same width), `children` the
  main pane. Wide screens show both; a phone shows the column, or the main pane while `open`.
  The main pane centres `children` in a reading column; with `full` they get its whole width.
  Members can fold the column (the button is added to its `PageHeader` or `PaneBar`; `[` does the same).
- A pane's head stays still while the content under it changes. `PageHeader` and `PaneBar` do this by
  themselves; give a head of your own the class `lg:pane-head`, and a bar fixed to the bottom of the pane
  `lg:pane-foot` (both need a background). Use each once per pane.
- `panel: Component` gives a page a compact form that opens as the second column beside any other
  page on wide screens (`WebPluginPanelProps`; open or close it with `useSetSidePanel()`). Phones and
  direct links still get the page.
- Pages are served only while `/meta.extensions` lists the extension. Core routes win URL clashes.

### Editor extensions

Load Tiptap extensions on demand together with the editor:

```ts
editor: () => import('./web/feature/editor').then((m) => m.featureEditor)
```

where `featureEditor: WebPluginEditorExtension = { extensions: (i18n, host) => [...] }`.
Extensions should only emit Markdown that the forum's renderer already supports.

### Replaceable components

`WebPluginSpec.replace` swaps one of the host's replaceable components (`PostBody`, `Avatar`,
`UserBadge`, `PostHeader`, `ThreadListItem`, `Composer.Toolbar`) while the extension runs. Each
replacement receives the component's props plus `Default`, the built-in implementation, and is
wrapped in `PluginErrorBoundary` (falling back to `Default` on error):

```tsx
defineWebPlugins({
	'forum-example': {
		replace: {
			Avatar: ({ Default, ...props }) => (
				<span className="ring">
					<Default {...props} />
				</span>
			),
		},
	},
})
```

When multiple running extensions replace the same component, the site owner can select which one to
use in `/admin/ops`; otherwise the extension ID sorting first wins and the host logs a warning.

## Testing

Use `createTestRuntime` from `@pluxum/runtime/testing` (PGlite, temp storage, real HTTP app):

```ts
const harness = await createTestRuntime()
harness.register(ForumCorePlugin, { migrations: CORE_MIGRATIONS_DIR })
harness.register(FakeAuth)
harness.register(ForumApiPlugin)
harness.register(ForumPostsPlugin, { migrations: POSTS_MIGRATIONS_DIR, initialConfig: {} })
await harness.runtime.startAll()

const response = await harness.request('/api/forum/ext/forum-reactions/react', { method: 'POST' })
await harness.close()
```

- `startAll()` does not throw when a plugin fails to start; check `getService` or `getState(id)` if
  a route returns 404.
- Boot checks require a valid `https://` `FORUM_PUBLIC_ORIGIN` for `auth`.
- Run tests and checks per package:
  - `pnpm --dir plugins/<name> test` and `pnpm --dir plugins/<name> typecheck`
  - `pnpm run check` / `pnpm run governance`
