# Coding agent 工作入口

本项目已迁移至 Pluxum v2 单进程架构（不再依赖 Pluxel）：前台 React Router 8 SSR、Hono API 入口与 `@pluxum/runtime` 在 `apps/web` 单一 Node 进程中运行。

## 目录结构

- `apps/web/`：单进程 Web 与 API 入口（`app/server.ts`、`app/routes.ts`、`vite.config.ts`），同时承载 `/admin` 管理页面。
- `packages/domain/`：共享 DTO、权限、错误键与管理契约。
- `packages/sdk/`：`definePlugin`、`pluginSchema`、`pluxumPackPlugin` 与 Oxlint 跨插件隔离规则（`@pluxum/sdk/oxlint`）。
- `packages/runtime/`：`@pluxum/runtime`（加载器、生命周期、迁移、配置/JWE 密钥、任务队列、缓存/限流、对象存储、Worker 池、Hono 集成）。
- `packages/ui/`：共享 HeroUI / React Aria 组件封装。
- `plugins/`：内置功能插件；每个插件通过 tsdown 构建（`tsdown.config.ts`），`migrations/` 存放 SQL 迁移，schema 由 `pluginSchema('<id>')` 限定。

## 工具链与常用命令

- `mise.toml` 管理工具版本（Node 24、pnpm 11）和开发环境变量。工具链是原版 Vite 8、Vitest、tsdown、Oxlint、Oxfmt，命令都走根 `package.json` 的 pnpm 脚本；构建顺序由 `pnpm -r` 按依赖拓扑决定，没有额外的任务编排工具，也没有 Git 钩子。
- 首次准备：`mise trust`、`mise install`、`pnpm install`。
- 本地开发基础设施：`docker compose -f compose.dev.yaml up -d`（PostgreSQL 19 `:5433` 与 Valkey `:6380`）。
- 开发服务：`pnpm dev` 在前台启动单进程 `apps/web`（`:3000`）。生产部署走 Docker（`Dockerfile` / `compose.yaml`，见 `docs/deploy.md`）。
- 检查与构建：
  - `pnpm run fix`：格式化并修复 lint 问题，提交前运行。格式不在 CI 里检查。
  - `pnpm run lint`：Oxlint（含类型检查与 `@pluxum/sdk/oxlint` 跨插件隔离规则）。
  - `pnpm run build`：按依赖顺序编译全部 `packages/*` 与 `plugins/*`，最后执行 `apps/web` 的 `react-router build`。
  - `pnpm run test`：根级 `vitest run` 单一全局 worker 池并发执行各包测试；需要先 `pnpm run build`（测试会加载依赖包的 `dist`）。
  - `pnpm run verify`（PR CI 同样运行它）：依次执行 `build`、`lint`、`test`。
  - 插件编写指南见 `docs/plugins.md`。

## 约束

- 插件间严禁直接导入其他插件的内部模块或 `database.ts`（仅允许根入口或 `/types`），由 `@pluxum/sdk/oxlint` 强制拦截。
- 所有第三方与 workspace 依赖须受 `pnpm-workspace.yaml` catalogs 约束；不要重新引入 `@pluxel/*` 依赖或 `experimentalDecorators`。

## 提交流程

- 迭代直接提交并推送到 `main`，不开 PR，也不触发 `main` 上的日常 CI / 镜像构建（`CI` 仅在 PR 与手动触发时运行，`Release` 仅在 `.tegami/**` 变更时运行）。
- 推送前只验证改动波及的部分：`pnpm run fix && pnpm run build && pnpm test --changed origin/main`。
- 在最终答复中报告实际验证结果与未验证边界。
