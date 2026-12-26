# S3 & Legacy Object Path Compatibility

Object storage is managed by `RuntimeStorageManager` in `@pluxum/runtime`.

## Key layout

- **Current (prefixed):** `RuntimeStorageManager.forPlugin('attachments')` writes all new objects
  under the plugin ID prefix:
  - `attachments/avatars/<userId>/<uuid>.<ext>`
  - `attachments/attachments/<uuid>/<filename>`
- **Legacy (unprefixed):** older objects live at `avatars/...` and `attachments/<uuid>/...`. When
  `legacyObjectCompat` is enabled (default for `attachments`), `get`/`exists` try the prefixed key
  first and fall back to the unprefixed key on the primary bucket; `delete` removes both (unless
  `readOnly` is set).

## Storage resolution order (`apps/web/app/server.ts`)

`resolveRuntimeStorage()` picks the active backend in priority order:

1. **`PLUXUM_STORAGE_S3_ENDPOINT`** — explicit S3 env. Uses explicit access keys,
   `PLUXUM_STORAGE_S3_ANONYMOUS=true`, or falls back to `pluxum.secrets['storage']`
   (`namespace:key`, `key`, `forum-storage:key`). Enables unprefixed fallback for `attachments`
   unless `legacyObjectCompat` is `false`.
2. **`PLUXUM_STORAGE_DIR`** — explicit local directory. Attaches any stored S3 bucket from
   `pluxum.config['storage']` as a fallback for `attachments` when `legacyObjectCompat` is enabled.
3. **Stored config** — `pluxum.config['storage']` + `pluxum.secrets['storage']`.
4. **Default local directory** — `<PLUXUM_DATA_DIR>/storage`.

## Environment variables

| Variable                                                                 | Purpose                                                                                  |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `PLUXUM_STORAGE_S3_ENDPOINT`                                             | Credential-free `http(s)://` bucket URL (path-style or virtual-hosted, `s3mini` format). |
| `PLUXUM_STORAGE_S3_ACCESS_KEY_ID`, `PLUXUM_STORAGE_S3_SECRET_ACCESS_KEY` | S3 key pair (set together; overrides `pluxum.secrets`).                                  |
| `PLUXUM_STORAGE_S3_ANONYMOUS`                                            | `true` / `1` for anonymous buckets without reading `pluxum.secrets`.                     |
| `PLUXUM_STORAGE_S3_REGION`                                               | Region (defaults to `'auto'` or stored bucket region).                                   |
| `PLUXUM_STORAGE_S3_BUCKET_ID`                                            | Overrides `attachments.bucketId` when selecting from `pluxum.config['storage']`.         |
| `PLUXUM_STORAGE_S3_REQUEST_SIZE_BYTES`                                   | Optional `s3mini` ranged read size (bytes).                                              |
| `PLUXUM_STORAGE_S3_REQUEST_ABORT_TIMEOUT_MS`                             | Optional `s3mini` request timeout (ms).                                                  |
| `PLUXUM_STORAGE_S3_MIN_PART_SIZE_BYTES`                                  | Optional `s3mini` multipart part size (`>= 5 MiB`).                                      |
| `PLUXUM_STORAGE_DIR`                                                     | Local object root directory (defaults to `<PLUXUM_DATA_DIR>/storage`).                   |
