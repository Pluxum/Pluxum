# Legacy S3 Storage & Object Path Compatibility

During the v1 (Pluxel) -> v2 (`@pluxum/runtime`) cutover, object storage moved from `ForumStoragePlugin` / `@pluxel/plugin-storage` into `@pluxum/runtime`'s `RuntimeStorageManager`.

## Object Path Differences

- **Pluxel v1 (`ForumAttachmentsPlugin` + `ForumStoragePlugin`)**:
  - Remote S3 objects were written directly under unprefixed keys stored in `plugin_attachments.attachments.object_key`:
    - `avatars/<userId>/<uuid>.<ext>`
    - `attachments/<uuid>/<filename>`
  - Local `ForumStoragePlugin` (`SimpleLocalS3Client`) stored objects under `<rootDir>/forum-buckets/<hex(bucketName)>/<sha256(key)[0..2]>/<sha256(key)>.{bin,json}` with unprefixed `key`.
  - `@pluxel/plugin-storage` (`LocalS3Client`) stored objects under `<rootDir>/buckets/<base32(bucketName)>/v1/objects/<base32(key)>/.object`.
- **Pluxum v2 (`RuntimeStorageManager.forPlugin('attachments')`)**:
  - New writes are always scoped under the plugin ID prefix:
    - `attachments/avatars/<userId>/<uuid>.<ext>`
    - `attachments/attachments/<uuid>/<filename>`
  - When legacy compatibility is enabled (the default for `attachments`), `get` and `exists` check the v2 prefixed key first and fall back to legacy unprefixed keys / legacy local layouts; `delete` cleans up both primary and legacy objects (unless `readOnly` is set).

## Cutover Migration (`scripts/cutover-from-pluxel.mjs`)

`cutover-from-pluxel.mjs` preserves v1 storage configuration and credentials without rewriting existing S3 objects:

1. Reads `ForumStoragePlugin` / `S3Plugin` bucket config from `config.json` (saved config wins over `S3_BUCKETS`, matching Pluxel `saved-first`; defaults to `.pluxel/s3` local bucket when `ForumAttachmentsPlugin` or `ForumStoragePlugin` was active without explicit bucket config) and selects `activeBucketId` from `attachments.bucketId` (default `default`).
2. Writes the normalized bucket catalog to `pluxum.config` under `plugin_id = 'storage'`.
3. Decrypts Pluxel Vault S3 credential records (`s3.credentials` / `s3.<bucketId>.credentials`, across default, `~forum-storage`, custom sub-namespaces, and bare `forum-storage` namespaces) in memory and seals them with the site's X25519 keyring into `pluxum.secrets` under `plugin_id = 'storage'`.

## Web Server Resolution Order (`apps/web/app/server.ts`)

`resolveRuntimeStorage()` resolves storage in the following priority order:

1. `PLUXUM_STORAGE_S3_ENDPOINT` (explicit v2 S3 env; uses `PLUXUM_STORAGE_S3_ACCESS_KEY_ID` + `PLUXUM_STORAGE_S3_SECRET_ACCESS_KEY`, or `PLUXUM_STORAGE_S3_ANONYMOUS=true`, or falls back to migrated `pluxum.secrets['storage']`, and enables `unprefixed` fallback for `attachments`).
2. `PLUXUM_STORAGE_DIR` (explicit v2 local directory; attaches any configured legacy local/S3 fallback).
3. `S3_BUCKETS` (legacy Pluxel JSON bucket array env; picks `PLUXUM_STORAGE_S3_BUCKET_ID` / `attachments.bucketId` / `'default'`, resolving Vault credentials from `pluxum.secrets['storage']`).
4. `pluxum.config['storage']` + `pluxum.secrets['storage']` (cutover-migrated config & JWE secrets).
5. Default v2 local directory (`<PLUXUM_DATA_DIR>/storage`).

## Environment Variables

### Primary v2 Storage

- `PLUXUM_STORAGE_S3_ENDPOINT`: Credential-free `http(s)://` bucket endpoint (path-style or virtual-hosted-style, same format as `s3mini`).
- `PLUXUM_STORAGE_S3_ACCESS_KEY_ID` / `PLUXUM_STORAGE_S3_SECRET_ACCESS_KEY`: S3 access key pair (must be set together; overrides `pluxum.secrets`).
- `PLUXUM_STORAGE_S3_ANONYMOUS`: Set `true` / `1` for anonymous S3 buckets without reading `pluxum.secrets`.
- `PLUXUM_STORAGE_S3_REGION`: S3 region (defaults to `'auto'` or the migrated bucket's region).
- `PLUXUM_STORAGE_S3_BUCKET_ID`: Overrides `attachments.bucketId` when selecting from `S3_BUCKETS` or migrated `pluxum.config['storage']`.
- `PLUXUM_STORAGE_S3_REQUEST_SIZE_BYTES`: Optional `s3mini` ranged read size in bytes.
- `PLUXUM_STORAGE_S3_REQUEST_ABORT_TIMEOUT_MS`: Optional `s3mini` request timeout in ms.
- `PLUXUM_STORAGE_S3_MIN_PART_SIZE_BYTES`: Optional `s3mini` multipart part size (`>= 5 MiB`).
- `PLUXUM_STORAGE_DIR`: Local v2 object root directory (defaults to `<PLUXUM_DATA_DIR>/storage`).

### Legacy Compatibility & Fallbacks

- `PLUXUM_STORAGE_LEGACY_COMPAT`: `'true'` by default (set `'false'` / `'0'` after all legacy objects have been copied under `attachments/`).
- `PLUXUM_STORAGE_LEGACY_BASE_DIR`: Base directory for resolving relative legacy `rootDir` values such as `.pluxel/s3` (defaults to `process.cwd()`).
- `PLUXUM_STORAGE_LEGACY_LOCAL_DIR`: Explicit legacy Pluxel local S3 root directory fallback (`pluxel-local` and `pluxel-storage-local`).
- `PLUXUM_STORAGE_LEGACY_LOCAL_BUCKET`: Legacy local bucket name (defaults to `'local'`).
- `PLUXUM_STORAGE_LEGACY_S3_ENDPOINT`, `PLUXUM_STORAGE_LEGACY_S3_ACCESS_KEY_ID`, `PLUXUM_STORAGE_LEGACY_S3_SECRET_ACCESS_KEY`, `PLUXUM_STORAGE_LEGACY_S3_REGION`: Separate legacy S3 bucket fallback when switching to a new bucket or local storage.
- `S3_BUCKETS`: Legacy Pluxel JSON bucket array env (supported as fallback when `PLUXUM_STORAGE_S3_ENDPOINT` and `PLUXUM_STORAGE_DIR` are unset).
