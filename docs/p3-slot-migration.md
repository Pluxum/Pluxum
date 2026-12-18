# P3: moving `apps/web/app/slots/forum-*` into plugin packages

Checklist for one slot folder. The golden samples are the commits to copy from:
`471dd2a` (reactions into `plugins/posts`, slot only), `579d9da` + `62e472f` + `26c0235` (tags into
`plugins/tags`, list page plus host bridge), `c063b7a` (how plugin pages are dispatched). Design:
`PLUXUM_PLATFORM_PLAN.md`, P3. Change no visuals and no behaviour; only move code.

## Where a folder goes

`plugins/<pkg>/src/web/<feature>/`, summed up by the package's single `src/web.tsx`. Owners (Lead's table):

| Folder(s)                                                         | Package                  |
| ----------------------------------------------------------------- | ------------------------ |
| accounts                                                          | `plugins/auth`           |
| anonymous, live, polls, schedule, wiki                            | `plugins/modes`          |
| mentions (done), outline, reactions (done), reads, revive, solved | `plugins/posts`          |
| every other folder                                                | the package of that name |

`src/web.tsx` exports one spec per **extension ID** (the ID `/meta` lists, e.g. `forum-solved`), so a package with
several features lists each: `defineWebPlugins({ 'forum-solved': { slots: { 'post.footer': AcceptedMark } } })`.
Use `git mv` so history follows. Move the folder's own tests next to the code only if they need no DOM; DOM tests
stay in `apps/web/tests` (the plugin packages' Vitest has no happy-dom).

## Package files (once per package, see the posts diff in `471dd2a`)

- `package.json`: `files` gets `src/web.tsx` and `src/web`; `exports` and `publishConfig.exports` get
  `"./web": { development, types, default }` all pointing at `./src/web.tsx`; `peerDependencies.react`.
- Dependencies, only what the moved code imports, all `catalog:` entries: `@pluxum/ui` (`workspace:*`),
  `@lingui/core`, `@lingui/react`, `lucide-react`, `@tanstack/react-query`, `react-router`; `react` and `@types/react`
  as devDependencies. These are the modules the import map shares (`FRONTEND_SHARED_MODULES`); anything else
  needs Lead. Then `vp install` and commit only your package's importers hunk of `pnpm-lock.yaml`.
- `tsconfig.json`: add `src/**/*.tsx` to `include` and `"jsx": "react-jsx"`.
- `apps/web/package.json` already depends on every built-in package; `lingui.config.ts` picks up
  `plugins/*/src/web` by itself. No change in either.
- A plugin never imports `apps/web` or another plugin's internals (the isolation lint refuses both).

## `slots.tsx`: delete only your own lines

Remove the folder's `import` and its `EXTENSIONS` entry. **Leave** `SLOT_ORDER`, `SLOT_LAST`,
`USER_HEADER_BADGE_EXTS`, `PROFILE_SECTIONS` and `SETTINGS_SECTIONS`: they order and group by extension ID and stay in
the host. The slot components are wrapped in the plugin's `PluginErrorBoundary` by the host. Slot props are typed by
`SlotProps` in `slots.tsx`; a component takes the same props as before.

## What a moved component imports instead of app internals

Already provided, so **do not add them again** (old import in a slot folder on the left):

| Old import                                                                         | Use instead                                                         |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `useRouteLoaderData('root')?.meta`, `rootLoader` type                              | `useMeta()` from `@pluxum/sdk/web` (`MetaDto \| null`)              |
| `lib/query`: `getForumJson`, `postForumJson`, `postExtJson`, `PostForumOptions`    | `@pluxum/ui` (same names)                                           |
| `lib/api-errors`: `apiErrorText`, `apiErrorTextOfBody`                             | `@pluxum/ui` (same names)                                           |
| `components/stage/stage`: `StageLink`, `useStageNavigate`                          | `@pluxum/ui` (same names)                                           |
| `lib/thread-context`: `useThreadContext`                                           | `useThread()`                                                       |
| `lib/ext-action`: `useExtAction`; `routes/ext-action`: `ExtActionResult`           | `useExtAction(extId)`; `ExtActionResult` (type)                     |
| `lib/target-post`: `useIsTargetPost`                                               | `useIsTargetPost(floor)`                                            |
| `lib/hotkeys`: `appHotkeys['post.like' / 'post.accept' / 'thread.markRead']`       | `usePostHotkey(id, run, { enabled })`                               |
| `lib/composer-options`: `useComposerOptions`, its types                            | `useComposerOptions()`, `ComposerOptionsState` (type)               |
| `meta.uiSlots.some(...)` to test another extension                                 | `useExtensionRunning(extId)`                                        |
| `lib/query` `createQueryClient`, `lib/web-plugins`                                 | host only; do not use                                               |
| `isUnread`, `avatarUrlOf`, `resolveNotificationHref`, `classifyNotificationTarget` | `@pluxum/domain`                                                    |
| `components/forum/rows`, thread list and links                                     | `ThreadList`, `useThreadHref`, `useOpenThreadRef`, `FoldListButton` |
| Tiptap suggestion popup (`components/composer/suggestion`)                         | `loadEditorHost()`, see Editor extensions                           |

Everything else the folder reaches into the app for (`lib/locale`, `lib/preview`, `lib/media`, `lib/stream`,
`lib/messages`, `lib/collections`, `lib/polls`, `hover-cards`, the root's `unreadNotifications`, ...) is used by one folder
only: its worker adds the member itself, named `use<Feature><Thing>` (`useQuotesPreview`, `useNotificationsUnread`)
so two workers never pick the same name. Pure data modules (`lib/polls`, `lib/collections`) move into the plugin
with their folder; the app's own copies stay until nothing uses them. Do not import app internals. The recipe:

1. SDK: a `useXxx` / component member on `WebHostBridge` with a doc comment, a safe value in `DETACHED_BRIDGE`
   (`null`, `false`, an idle object, a component returning `null`; never a throw), and a plain exported wrapper
   (`export function useXxx() { return useContext(WebHostContext).useXxx() }`, with the `react/hooks` disable comment the
   others carry). Name it after the app function it wraps.
2. Host: implement it in `apps/web/app/lib/web-host.ts`. Anything that pulls in a heavy dependency (Tiptap) loads
   through a dynamic `import()` (see `loadEditorHost`), never a static one.
3. Tests: detached default and a provided bridge in `packages/sdk/tests/web-host.test.tsx`; host behaviour in
   `apps/web/tests`.
4. Pure code with no React or DOM goes to `@pluxum/domain` with a test in `packages/domain/tests`, not into the bridge.

Reaching a host-owned place (a notice above pages, a dialog, a profile section) is a slot, not an import:
the core slots are `UI_SLOTS` (domain) / `CORE_SLOTS` (SDK) / `SlotProps` (`slots.tsx`). New ones are
`shell.notice` and `user.manage`; a profile tab sits in a `PROFILE_SECTIONS` group (`collections` is one). The
backend plugin names its slots in `registerUiSlots`; the frontend renders only what `/meta` lists.

## Pages

A page is `WebPluginSpec.pages: [defineWebPluginPage({ path, list, nav, carry, loader, component })]`, see
`plugins/tags/src/web/tags/tag-page.tsx`. The loader runs on the server with the in-process forum API
(`api.call('/ext/<id>/...')`, `api.orThrow`); params arrive decoded; `?cpage` is the list's page beside an open thread.
Use `list: true` for a thread list that opens threads beside it. The loader also receives `meta` (the
`/meta` the host read) and `i18n` (the visitor's language, for `title`: ``t(i18n)`通知` ``).

A page that is a list of its own things with a detail (`/messages` and `/messages/:id`) declares
`detail: { path: ':id', loader, component }` (not with `list`; `defineWebPluginPage<TData, TDetail, TContext>`
types the three). The host cannot nest a detail route below a page, because a page one segment deeper
(`/tags/:name`) is the same URL shape and only the loaders know which is meant, so a detail URL is served by the
route of its own depth and the one loader runs the page's loader and the detail's together. The page draws the
detail itself: `props.renderDetail?.(context)` (null on the page's own URL), and `context` reaches the detail as
`props.context`, as an outlet context does. The page component stays mounted while details change (it is the same
component at the same place) but its loader reruns with every detail, so keep what must not reset in state.
The stage stays the page's own (`layer: 'page'`): the detail does not deepen it, so the page lays out list and detail
on desktop and phone itself (`detailOpen`, and its own back link). A page's own path wins a URL over another page's
detail; the page and detail paths together have at most 4 segments and the detail never starts with `t`.

A route in `apps/web/app/routes/*.tsx` that belongs to a plugin (`collection.tsx`, `messages.tsx`,
`conversation.tsx`, `moderation.tsx`, ...) becomes a plugin page in the same change: move the
loader and component, then delete the file, its `route(...)` in `routes.ts` (with its `t/:id` child) and the
`forumApi` call it alone used. Core routes win a URL clash, so the old route must go. Your card says which ones move. The page is served only while `/meta.extensions` lists the extension; a page-only plugin
registers `forum.registerUiSlots({ id, slots: [] })`.

## Editor extensions

`WebPluginSpec.editor: () => import('./web/<feature>/editor').then((m) => m.xEditor)`, where
`xEditor: WebPluginEditorExtension = { extensions: (language, host) => [...host.createSuggestionExtension<T>({...})(language)] }`.
It loads with the editor only, and only while `/meta` lists the extension in `composer.editor`.

## i18n, lockfile and merge conflicts

Messages stay Chinese (`t`, `Trans`, `msg`). After moving, run `pnpm --dir apps/web i18n:extract` **without
`--clean`** (only reference paths in `en.po` / `zh-CN.po` change) and commit the result. Never run `lingui extract
--clean` or `i18n:check` to "fix" the catalogs in your branch. Lead re-runs extract once after merging all branches and
takes the `.po` files from that run, so on a `.po` conflict take either side. In `pnpm-lock.yaml` keep only your
package's importer hunk; on a conflict re-run `vp install` after the merge instead of editing by hand.

## Before you commit

- `grep -rn "slots/forum-" apps/web/app --include=*.ts --include=*.tsx | grep -v "^apps/web/app/slots/"` stays empty.
- A test per moved page or bridge member (route table, loader, stopped plugin gives 404, rendered output), modelled on
  `apps/web/tests/tags-page.test.tsx` and `composer-editor.test.tsx`.
- `vp check --fix`, `vp run governance:check`, the tests of the packages you touched, then `vp run verify`
  (on a busy machine use `vp run --concurrency-limit=2 verify`). Report the real result.
- One commit per folder or tightly related group; the message names the folder and the package.

## Replaceable components

`WebPluginSpec.replace` swaps one of six host components while its extension runs: `PostBody`, `Avatar`,
`UserBadge`, `PostHeader`, `ThreadListItem`, `Composer.Toolbar`. Props are `ReplaceableComponentProps[name]` in
`@pluxum/sdk/web` (built on `@pluxum/domain` DTOs); a replacement also receives `Default`, the built-in
implementation taking the same props, so it can wrap instead of redraw:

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

The host side is `apps/web/app/lib/replaceable.tsx`: `Replaceable(name, BuiltIn)` wraps each render point
(`user-avatar.tsx`, `rows.tsx` `ThreadRow`, `post.tsx` `PostHeader` / `PostBody`, `role-manager.tsx` `UserBadge`,
`slots.tsx` `ComposerToolbarSlots`). It looks at `/meta` `extensions`, wraps the replacement in
`PluginErrorBoundary` and falls back to the built-in when it throws. `Composer.Toolbar` is the cluster of buttons
extensions put into the composer (not the editor's formatting row); `ThreadListItem` is a topic row (notes keep
their card).

Several running extensions replacing the same component: the one whose extension ID sorts first wins (compared by
code unit) and the host warns once (server log, development console). Letting the site owner choose is P4 (admin
pages); until then the rule is this one.
