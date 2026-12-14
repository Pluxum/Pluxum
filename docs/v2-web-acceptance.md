# v2 Web 隔离集成验收说明

本文档说明 Pluxum v2 Web（`apps/web`）的隔离集成验收测试与独立 E2E 验收脚本的运行方式、隔离边界以及当前观测到的运行时前置条件。

## 1. 验收组成

验收分为两层，互不干扰现有数据库、Redis/Valkey、真实密钥或生产配置：

1. **Vitest 进程内集成验收**：[`apps/web/tests/v2-acceptance.test.ts`](../apps/web/tests/v2-acceptance.test.ts)
   - 使用临时目录上的 PGlite 数据库（`PGlite.create(tempDir)`）、临时本地对象存储、临时生成的 JWE keyring，以及仅用于测试的纯内存会话 `RedisManagerLike` 实现（覆盖 `SessionStore` 使用的 6 个脚本，不连接任何外部 Redis）。
   - 启动 v2 核心与 Web 业务插件栈（`core`、`markdown`、`cache`、`auth`、`accounts`、`api`、`posts`、`moderation`、`rates`、`notifications`、`tags`、`attachments`、`search`），并通过 `setInProcessApiFetch` 对接 `apps/web/app/routes/*`。
   - 覆盖：
     - `/api/forum/ping`、`/api/forum/meta`、响应头 `X-Pluxum-Plugin-Epoch`；
     - 合成账号注册（`/api/forum/accounts/register`）、`/api/forum/accounts/me`、跨站 `Origin` 拒绝（403 `request.cross_site`）、错误密码拒绝（422 `account.credentials`）、退出登录（`/api/forum/auth/logout`）、以及通过 `routes/login.tsx` `action` 重新登录；
     - 合成管理员通过 `/api/forum/auth/test-login`（临时随机 `FORUM_TEST_LOGIN_TOKEN_SHA256`）创建普通版块（`/api/forum/categories`）；
     - 附件上传（PNG 图片 + `text/plain` 文档，`/api/forum/ext/forum-attachments/upload`）、下载（`/api/forum/ext/forum-attachments/files/:id`）、`nosniff` 与 `ETag`/`304` 条件缓存校验；
     - 通过 `routes/thread-new.tsx` `action` 发帖（关联附件 URL）、公开 API 回帖（`/api/forum/threads/:id/posts`）、`routes/thread.tsx` `loader` 读取详情与附件列表；
     - `@node-rs/jieba` 中文分词与 `tsvector` 全文搜索索引与查询（`/api/forum/search` 与 `routes/search.tsx` `loader`），包含 `threadsOnly`、`categoryId`、`authorId` 过滤以及编辑/删除回复后的索引同步。

2. **真实单进程 HTTP E2E 验收脚本**：[`scripts/verify-web-v2-acceptance.mjs`](../scripts/verify-web-v2-acceptance.mjs)
   - 在随机本地空闲端口启动真实的 `apps/web` 单进程服务，显式清空或覆盖环境变量（`DATABASE_URL`、`REDIS_URL`、`REDIS_CONNECTIONS`、`FORUM_TEST_REDIS_URL`、`PLUXUM_DATA_DIR`、`PLUXUM_PGLITE_DIR`、`PLUXUM_STORAGE_DIR`、`PLUXUM_SECRET_KEY_FILE`），不读取 `.env`、不连接 `127.0.0.1:5433` 或 `127.0.0.1:6380`。
   - 对真实 HTTP 端口发起 SSR 页面（`/`、`/c/e2e-acceptance/t/:ref`、`/search?q=...`）与公开 JSON API 请求，验证注册、登录、退出、发帖、回帖、附件上传下载（含 `304`）、搜索索引与查询、编辑与删帖同步。
   - 退出时自动终止子进程并清理临时目录与临时 Docker 容器。

## 2. 运行方法

### 2.1 运行 Vitest 集成验收（无外部服务依赖）

在仓库根目录执行（需先完成工作区依赖安装与基础包构建）：

```sh
vp run @pluxum/web#test
```

若仅运行该验收文件：

```sh
pnpm --dir apps/web exec vitest run tests/v2-acceptance.test.ts
```

### 2.2 运行真实单进程 E2E 验收脚本

**开发模式（默认：临时 PGlite + 临时 Docker Valkey 9.1.2）**：

```sh
node scripts/verify-web-v2-acceptance.mjs --mode=dev
```

**生产构建模式（临时 Docker PostgreSQL 19 + 临时 Docker Valkey 9.1.2）**：

先构建插件与 `@pluxum/web` 产物，再运行 `--mode=prod`：

```sh
pnpm -r --filter "./plugins/*" --workspace-concurrency=2 exec vp pack
vp run @pluxum/web#build
node scripts/verify-web-v2-acceptance.mjs --mode=prod
```

若需使用外部已隔离的临时实例，可传入 `--database-url=<url>` 和/或 `--redis-url=<url>`（务必确认指向空白临时实例而非现网或开发库）。

## 3. 运行时限制与已知条件

- **会话依赖 Redis/Valkey**：`apps/web/app/server.ts` 在未配置 `REDIS_URL` / `REDIS_CONNECTIONS` 时会回退到 `NOOP_REDIS_MANAGER`，`ForumAuthPlugin` 在 `openSession()`（注册/登录/`test-login`）阶段会因无会话存储抛出 `RedisUnavailableError`。因此真实进程 E2E 验收必须提供隔离的 Valkey/Redis（脚本默认启动一次性 `valkey/valkey:9.1.2` 容器）；Vitest 验收则通过内存实现 `SessionStore` 脚本完成隔离验证。
- **生产模式数据库与 HTTPS Origin 约束**：`apps/web/app/server.ts` 在 `NODE_ENV=production` 下强制要求 `DATABASE_URL`（不允许回退 PGlite），`ForumAuthPlugin` 在生产模式下拒绝 `http://` 前缀的 `publicOrigin`，且生产服务端 `build/server/index.js` 在运行时通过 Node ESM 加载各插件的 `dist/` 产物（因此 `--mode=prod` 需先编译各插件 `dist`）。
- **无外部投递**：两套验收均未配置 SMTP、Push VAPID 或远程联邦账号，邮件确认在未启用 mailer 时自动视为已确认，不会产生外部投递。
