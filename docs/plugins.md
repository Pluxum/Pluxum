# Writing a Pluxum plugin

Guide for built-in (`plugins/*`) and external Pluxum plugins. See `plugins/posts` for a full
multi-feature example and `plugins/core` for the core services (`forum`, `auth`, `api`).

## Package layout

| File               | Purpose                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------ |
| `package.json`     | Package metadata, `exports` (`./src/index.ts` in dev, `dist` in prod), `migrations`, `pluxum` manifest |
| `tsconfig.json`    | TypeScript config (`jsx: "react-jsx"` if shipping `./web`)                                             |
| `tsdown.config.ts` | Bundles server (and optional `./web`) with shared deps in `neverBundle`                                |
| `vitest.config.ts` | Plain `defineConfig` from `vitest/config`                                                              |
| `migrations/*.sql` | PostgreSQL migrations scoped to `plugin_<id>`                                                          |

Declare the plugin manifest in `package.json`:

```json
"pluxum": { "id": "posts", "engine": "^1.0.0", "inject": ["forum", "api"], "provides": "posts" }
```

- `id`: lowercase words separated by hyphens (`PLUGIN_ID_RE`). Reserved IDs (`storage`,
  `plugin-safety`) are rejected.
- `engine`: required `PLUGIN_API_VERSION` range (`@pluxum/sdk`). New slots/services/hooks bump
  minor; breaking changes bump major.
- Dependencies: declare `@pluxum/sdk`, `better-result`, `drizzle-orm`, `zod`, and any imported
  `@pluxum/*` packages; keep `@pluxum/runtime` as a `devDependency`.
- Use explicit extensions on relative imports inside `src/` (e.g. `'./config.ts'`).

## Plugin class

```ts
export class ForumTrustPlugin extends definePlugin({
	id: 'trust',
	inject: ['forum', 'posts'],
	provides: 'trust',
	config: ForumTrustConfig,
	database: trustTables,
}) {
	override setup(): TrustApi {
		// Available: this.forum, this.posts, this.ctx.{config,db,log,...}
		this.posts.registerReactionListener((event) => this.onReaction(event)) // auto-disposed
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

- **Services:** core services are `forum`, `auth`, `api`, `posts`. Use `optional: [...]` for
  optional dependencies (unset when absent). Omit `provides` and return `void` if exposing no API.
- **Public API:** return a plain object from `setup()`, never `this`.
- **Automatic cleanup:** any injected `register*` call returning a disposer is auto-bound and runs
  on stop, as do `ctx.jobs`. Register other resources (timers, sockets, `ingress.mount`) via
  `this.ctx.onDispose(...)`. Disposers run in reverse order.
- **Isolation:** never import another plugin's internal files or `database.ts`—only use injected
  services and root/`/types` exports (enforced by `@pluxum/sdk/oxlint`).

## Runtime context (`this.ctx`)

| Property                  | Purpose                                                                                                                                                                                           |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `log`                     | Structured pino logger (SQL parameters are auto-redacted on errors).                                                                                                                              |
| `db`                      | Drizzle handle scoped to `plugin_<id>`. Inside `db.transaction`, always query via `tx`.                                                                                                           |
| `secrets`                 | Encrypted KV store: `get(key)`, `set(key, value)`, `delete(key)`.                                                                                                                                 |
| `storage`                 | Object storage scoped under `<plugin id>/`.                                                                                                                                                       |
| `cache`, `rates`, `redis` | Cache, sliding-window rate limiter, and optional Redis/Valkey client.                                                                                                                             |
| `http.fetch`              | Outbound HTTP client with SSRF protection and safe cross-origin redirects.                                                                                                                        |
| `jobs`                    | `memoryEvery('1m', name, fn)` (in-process), `every('*/5 * * * *', name, fn)` (persistent pg-boss UTC cron, memory fallback on PGlite; must be idempotent), `work` + `enqueue` (background queue). |
| `config`                  | Validated Zod 4 config object.                                                                                                                                                                    |

## Configuration, secrets & sudo

Define schemas with Zod 4 and attach admin UI hints via `.meta({ title, description, 'x-ui': ... })`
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

| `'x-ui'` option         | Behavior                                                                                                                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `widget: 'password'`    | Rendered on `/admin/plugins/<id>` and stored encrypted in `pluxum.secrets`.                                                                                               |
| `secretTarget: '<key>'` | Marks an endpoint/host field paired with a secret. Changing it while the secret exists requires re-entering the secret (`422 SECRET_REENTRY_REQUIRED`) and triggers sudo. |
| `moduleSwitch: true`    | Ties a boolean to the module's top-level on/off switch instead of rendering a separate field.                                                                             |
| `requires: ['<path>']`  | Links dependent booleans in the admin form (still enforce the check in plugin code).                                                                                      |
| `widget: 'boards'`      | Board picker storing slugs as a list or comma-separated string.                                                                                                           |
| `sudo: true`            | Requires fresh sudo only when this field changes.                                                                                                                         |

**Reloads:** secrets save before config applies, and secret-only updates reload running plugins.
Without `this.ctx.onConfigChange`, config changes restart the plugin and its running dependents
(rolling back if startup fails). With `onConfigChange`, always read `this.ctx.config` dynamically.

**Sudo & disable guards:** writing secrets, editing any installed (external) plugin's config, or
editing a schema-less plugin always requires sudo. Built-in plugins opt in for other actions:

```ts
definePlugin({
	id: 'forum-example',
	config: ExampleConfig,
	sudo: { config: true, enable: true, disable: true }, // omit keys that don't need sudo
})
```

- Disabling a plugin also requires sudo if any dependent plugin it would stop sets `sudo.disable`.
- Use `this.ctx.onBeforeDisable(guard)` to block disabling (including cascade stops): return
  `{ code, message }` to refuse with `409`, or `null` to allow. Uninstalls and safety recalls bypass
  this guard.

## Actions & HTTP routes

- **Ext actions:** `this.api.registerExtAction({ extId, action, method, login, input, output, handle })`
  with Zod schemas (`GET` inputs bind to query string strings).
- **Downloads:** `this.api.registerExtFile({ extId, read })`.
- **Custom routes:** inject `ingress` and call `this.ctx.onDispose(this.ingress.mount(prefix, honoApp))`.

## Database & migrations

```ts
// Schema only: drizzle-kit loads this as CommonJS, so do not use `import.meta`.
import { pluginSchema } from '@pluxum/sdk'
import { uuid } from 'drizzle-orm/pg-core'

export const postsSchema = pluginSchema('posts') // PostgreSQL schema `plugin_posts`
export const drafts = postsSchema.table('drafts', { id: uuid('id').primaryKey() })
export const postsTables = { drafts }
```

Export the migrations path from `index.ts`:

```ts
export const POSTS_MIGRATIONS_DIR = resolve(import.meta.dirname, '../migrations')
```

Start baseline SQL files with `CREATE SCHEMA IF NOT EXISTS "plugin_<id>";`, separate statements with
`--> statement-breakpoint`, and test with `runPluginMigrations` in Vitest. Install review scans SQL
and flags destructive DDL, `DO` blocks, function bodies, and unrecognized statements for admin
approval.

## Frontend (`./web`)

Export one `WebPluginSpec` per extension ID from `src/web.tsx`:

```tsx
export const webPlugins = defineWebPlugins({
	'forum-example': {
		slots: { 'post.footer': ExampleMark },
	},
})
```

### Pages

Register pages via `pages: [defineWebPluginPage({ path, list, detail, aside, panel, nav, carry, loader, component })]`:

- **Server loaders** receive the in-process `api` (`api.call('/ext/<id>/...')`, `api.orThrow`),
  decoded `params`, `meta`, and visitor `i18n`. Pages are served only while the extension is listed
  in `/meta.extensions`; core routes always win URL conflicts.
- **Thread lists (`list: true`)**: opens threads beside the list (`?cpage` tracks pagination).
- **List + detail (`detail: { path: ':id', loader, component }`)**: for custom master-detail routes
  like `/messages/:id` (cannot combine with `list`; combined path ≤ 4 segments, detail cannot start
  with `t`). Both loaders run together; render `props.renderDetail?.(context)`.
- **Two-column pages (`aside: true`)**: render with `SidePanes` from `@pluxum/sdk/web` (`aside` =
  fixed-width sidebar, `children` = reading column, or `full` for full width; foldable via
  `PageHeader`/`PaneBar` or `[`). For sticky pane bars outside `PageHeader`/`PaneBar`, use
  `lg:pane-head` and `lg:pane-foot` (with a background, once per pane).
- **Side panel (`panel: Component`)**: opens a compact column beside any page on wide screens
  (`WebPluginPanelProps`, controlled via `useSetSidePanel()`); phones and direct links render the
  full page.

### Editor extensions

Lazy-load Tiptap extensions with the editor and emit only Markdown the forum renderer supports:

```ts
editor: () => import('./web/feature/editor').then((m) => m.featureEditor)
// featureEditor: WebPluginEditorExtension = { extensions: (i18n, host) => [...] }
```

### Replaceable components

`WebPluginSpec.replace` overrides one of `PostBody`, `Avatar`, `UserBadge`, `PostHeader`,
`ThreadListItem`, or `Composer.Toolbar`. Replacements receive normal props plus `Default` (the
built-in component) and fall back to `Default` inside `PluginErrorBoundary` on error:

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

If multiple running extensions replace the same component, admins pick the winner in `/admin/ops`
(otherwise lowest extension ID wins with a warning).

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

- `startAll()` does not throw on plugin failure—check `getService()` or `getState(id)` if a route
  returns `404`.
- Boot checks require a valid `https://` `FORUM_PUBLIC_ORIGIN` when testing `auth`.
- Run checks:
  - Per package: `pnpm --dir plugins/<name> test` and `pnpm --dir plugins/<name> typecheck`
  - Repo-wide: `pnpm run check` (format + lint) or `pnpm run verify` (build + lint + test)
