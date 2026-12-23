# Stored S3 & Object Path Compatibility

Object storage lives in `@pluxum/runtime`'s `RuntimeStorageManager`.

## Object Path Layout

- **Unprefixed legacy object keys** (retained read/exists/delete fallback for `attachments`):
  - `avatars/<userId>/<uuid>.<ext>`
  - `attachments/<uuid>/<filename>`
- **Current prefixed keys** (`RuntimeStorageManager.forPlugin('attachments')`):
  - New writes are always scoped under the plugin ID prefix:
    - `attachments/avatars/<userId>/<uuid>.<ext>`
    - `attachments/attachments/<uuid>/<filename>`
  - When `legacyObjectCompat` is enabled (the default for `attachments`), `get` and `exists` check
    the prefixed key first and fall back to unprefixed keys on the primary bucket; `delete` cleans
    up both (unless `readOnly` is set).

## Web Server Resolution Order (`apps/web/app/server.ts`)

`resolveRuntimeStorage()` resolves storage in the following priority order:

1. `PLUXUM_STORAGE_S3_ENDPOINT`: explicit S3 env. Uses `PLUXUM_STORAGE_S3_ACCESS_KEY_ID` +
   `PLUXUM_STORAGE_S3_SECRET_ACCESS_KEY`, or `PLUXUM_STORAGE_S3_ANONYMOUS=true`, or falls back to
   stored `pluxum.secrets['storage']` (checking `namespace:key`, `key`, and `forum-storage:key`).
   Enables `unprefixed` fallback for `attachments` unless `legacyObjectCompat` is `false` in stored
   config.
2. `PLUXUM_STORAGE_DIR`: explicit local directory. If stored `pluxum.config['storage']` points the
   active bucket at a remote S3 endpoint and `legacyObjectCompat` is enabled, attaches it as a
   fallback for `attachments`.
3. `pluxum.config['storage']` + `pluxum.secrets['storage']`: stored bucket catalog and JWE secrets.
4. Default local directory (`<PLUXUM_DATA_DIR>/storage`).

## Environment Variables

- `PLUXUM_STORAGE_S3_ENDPOINT`: Credential-free `http(s)://` bucket endpoint (path-style or
  virtual-hosted-style, same format as `s3mini`).
- `PLUXUM_STORAGE_S3_ACCESS_KEY_ID` / `PLUXUM_STORAGE_S3_SECRET_ACCESS_KEY`: S3 access key pair
  (must be set together; overrides `pluxum.secrets`).
- `PLUXUM_STORAGE_S3_ANONYMOUS`: Set `true` / `1` for anonymous S3 buckets without reading
  `pluxum.secrets`.
- `PLUXUM_STORAGE_S3_REGION`: S3 region (defaults to `'auto'` or the stored bucket's region).
- `PLUXUM_STORAGE_S3_BUCKET_ID`: Overrides `attachments.bucketId` when selecting from stored
  `pluxum.config['storage']`.
- `PLUXUM_STORAGE_S3_REQUEST_SIZE_BYTES`: Optional `s3mini` ranged read size in bytes.
- `PLUXUM_STORAGE_S3_REQUEST_ABORT_TIMEOUT_MS`: Optional `s3mini` request timeout in ms.
- `PLUXUM_STORAGE_S3_MIN_PART_SIZE_BYTES`: Optional `s3mini` multipart part size (`>= 5 MiB`).
- `PLUXUM_STORAGE_DIR`: Local object root directory (defaults to `<PLUXUM_DATA_DIR>/storage`).
