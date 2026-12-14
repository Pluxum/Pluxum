# Coding agent 工作入口

本项目已迁移至 Pluxum v2 单进程架构（不再依赖 Pluxel）：前台 React Router 8 SSR、Hono API 入口与 `@pluxum/runtime` 在 `apps/web` 单一 Node 进程中运行。

## 目录结构

- `apps/web/`：单进程 Web 与 API 入口（`app/server.ts`、`app/routes.ts`、`vite.config.ts`），同时承载 `/admin` 管理页面。
- `packages/domain/`：共享 DTO、权限、错误键与管理契约。
- `packages/sdk/`：`definePlugin`、`pluginSchema`、`pluxumPackPlugin` 与 Oxlint 跨插件隔离规则（`@pluxum/sdk/oxlint`）。
- `packages/runtime/`：`@pluxum/runtime`（加载器、生命周期、迁移、配置/JWE 密钥、任务队列、缓存/限流、对象存储、Worker 池、Hono 集成）。
- `packages/ui/`：共享 HeroUI / React Aria 组件封装。
- `plugins/`：内置功能插件；每个插件通过 `vp pack` 构建，`migrations/` 存放 SQL 迁移，schema 由 `pluginSchema('<id>')` 限定。

## 工具链与常用命令

- `mise.toml` 管理工具版本（Node 24、pnpm 11、hk、pitchfork、vite-plus）和开发环境变量；`vp`（Vite+）是构建、测试、格式化与 lint 的统一入口。
- 首次准备：`mise trust`、`mise install`、`vp install`，已有 Git 仓库运行 `vp run hooks:install`。
- 本地开发基础设施：`docker compose -f compose.dev.yaml up -d`（PostgreSQL 19 `:5433` 与 Valkey `:6380`）。
- 开发服务：`pitchfork.toml` 声明单进程 `web`（`:3000`）和 `web-public`（生产构建本地试跑）；`vp run dev` 启动 Pitchfork `web` 守护进程，`vp run dev:local` 在前台启动 `apps/web`。修改服务配置后运行 `pitchfork daemons --json`；修改 `hk.pkl` 后运行 `hk validate`。
- 检查与构建：
  - `vp check` / `vp check --fix`：运行 Oxfmt 与 Oxlint（含类型检查与 `@pluxum/sdk/oxlint` 跨插件隔离规则）。
  - `vp run governance:check`：运行 `scripts/check-workspace-governance.mjs`，校验 workspace catalog、禁止 `@pluxel/*` 残留及插件目录规范。
  - `vp run build` / `vp run workspace:build`：编译全部 `packages/*` 与 `plugins/*` 并执行 `apps/web` 的 `react-router build`。
  - `vp run verify`（CI 运行 `vp run --concurrency-limit=2 workspace:verify`）：依次执行 `governance:check`、`verify:checks`、`workspace:test`、`workspace:build`。

## 约束

- 插件间严禁直接导入其他插件的内部模块或 `database.ts`（仅允许根入口或 `/types`），由 `@pluxum/sdk/oxlint` 强制拦截。
- 所有第三方与 workspace 依赖须受 `pnpm-workspace.yaml` catalogs 约束；不要重新引入 `@pluxel/*` 依赖或 `experimentalDecorators`。
- 完成修改后运行 `vp run verify` 并在最终答复中报告实际验证结果与未验证边界。
