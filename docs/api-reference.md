# API Reference

Complete verified reference for every export across all 7 entrypoints of `db-bucket`.

---

## 1. `db-bucket` (Universal Entrypoint)

### Constants

| Name | Value |
| --- | --- |
| `ALLOWED_IMAGE_MIME_TYPES` | `['image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const` |
| `DEFAULT_MAX_FILE_SIZE_BYTES` | `524288` (`512 * 1024`, 512 KB) |
| `UUID_REGEX` | `/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i` |
| `OBJECT_ID_REGEX` | `/^[0-9a-f]{24}$/i` |

### Error Classes

All errors extend `DbBucketError` (which extends `Error` with `code`, `statusCode`, and optional `details`).

| Class | `code` | `statusCode` | Extra Property |
| --- | --- | :---: | --- |
| `DbBucketError` | custom | custom | `details?: Record<string, unknown>` |
| `ValidationError` | `'VALIDATION_ERROR'` | `400` | — |
| `UnauthorizedError` | `'UNAUTHORIZED'` | `403` | — |
| `NotFoundError` | `'NOT_FOUND'` | `404` | — |
| `PayloadTooLargeError` | `'PAYLOAD_TOO_LARGE'` | `413` | — |
| `InvalidFileTypeError` | `'INVALID_FILE_TYPE'` | `415` | — |
| `RateLimitExceededError` | `'RATE_LIMIT_EXCEEDED'` | `429` | `retryAfterSeconds?: number` |

### Validation & Sanitization Helpers

| Function | Signature | Behavior |
| --- | --- | --- |
| `extensionForMimeType` | `(mimeType?: AllowedImageMimeType) => string` | Returns `'jpg' \| 'png' \| 'webp' \| 'gif' \| 'bin'`. |
| `isAllowedMimeType` | `(value: unknown) => value is AllowedImageMimeType` | Type guard checking `ALLOWED_IMAGE_MIME_TYPES`. |
| `isValidId` | `(id: unknown, customValidator?: (value: string) => boolean) => id is string` | Checks non-empty string (`<= 128`), no control chars, matches UUID or ObjectId (or custom validator). |
| `assertValidId` | `(id: unknown, customValidator?: (value: string) => boolean) => string` | Throws `ValidationError` if invalid. |
| `sanitizeFilename` | `(name?: string, mimeType?: AllowedImageMimeType) => string` | Strips paths (`/`/`\`), `..`, quotes, semicolons, CR/LF, control chars; max 128 chars; fallback `image.<ext>`. |
| `sanitizeMetadata` | `(input?: Record<string, unknown>, maxDepth = 4) => Record<string, unknown>` | Recursively strips `__proto__`, `constructor`, `prototype`, `$`-prefixed, and dot-path keys. Throws `ValidationError` if top-level is not a plain object. Max 50 keys per object. |
| `sanitizeTags` | `(tags?: string[]) => string[]` | Trims, strips control chars & leading `$`, removes reserved keys, deduplicates. Max 32 tags, max 64 chars each. |
| `sanitizeOwnerId` | `(ownerId?: string) => string \| undefined` | Trims; rejects `$`-prefix, control chars, reserved keys, length `> 128`. |
| `validateQueryOptions` | `(options?: QueryOptions, customIdValidator?: (v: string) => boolean) => NormalizedQueryOptions` | Defaults `limit: 20` (clamped `1..100`), validates `cursor`, `mimeType`, `ownerId`, `tags`. |

### Core Types

```ts
type AllowedImageMimeType = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif';

interface ImageDimensions {
  width: number;
  height: number;
}

interface ImageMetadata {
  id: string;
  mimeType: AllowedImageMimeType;
  sizeBytes: number;
  sha256: string;
  originalName: string;
  width?: number;
  height?: number;
  ownerId?: string;
  tags: string[];
  metadata: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

interface ImageRecord extends ImageMetadata {
  data: Uint8Array;
}

type BinaryInput = Uint8Array | ArrayBuffer | ArrayBufferView | string | Blob;

interface UploadOptions<TContext = unknown> {
  originalName?: string;
  ownerId?: string;
  tags?: string[];
  metadata?: Record<string, unknown>;
  deduplicate?: boolean;
  rateLimitKey?: string;
  context?: TContext;
  id?: string;
}

interface QueryOptions {
  tags?: string[];
  ownerId?: string;
  mimeType?: AllowedImageMimeType;
  limit?: number;
  cursor?: string;
}

interface NormalizedQueryOptions {
  tags?: string[];
  ownerId?: string;
  mimeType?: AllowedImageMimeType;
  limit: number;
  cursor?: string;
}

interface QueryResult {
  items: ImageMetadata[];
  nextCursor: string | null;
}

type HeaderMap = Headers | Record<string, string | string[] | undefined>;

interface ServeOptions {
  request?: { headers: HeaderMap };
  headers?: HeaderMap;
  cacheControl?: string;
  disposition?: 'inline' | 'attachment';
}

type AuthorizeAction = 'get' | 'delete' | 'serve';
type AuthorizeFn<TContext = unknown> = (
  record: ImageMetadata,
  context: TContext | undefined,
  action: AuthorizeAction,
) => boolean | Promise<boolean>;

type RateLimitResult = boolean | { allowed: boolean; retryAfterSeconds?: number };
type RateLimitHook<TContext = unknown> = (
  key: string,
  context: TContext | undefined,
) => RateLimitResult | Promise<RateLimitResult>;
```

---

## 2. `db-bucket/client` (Browser Only)

### `prepareBlobUpload(file: File | Blob, options?: PrepareUploadOptions): Promise<PreparedBlobUpload>`

Compresses and resizes an image in the browser using `OffscreenCanvas` + `createImageBitmap` (with automatic fallback to HTML5 `<canvas>` + `Image` + `URL.createObjectURL`). Canvas re-encoding strips EXIF/GPS metadata automatically.

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `maxDimension` | `number` | `800` | Max width or height in px (proportional, never upscales). |
| `quality` | `number` | `0.75` | Encoding quality in `(0, 1]`. |
| `preferredFormat` | `'image/webp' \| 'image/jpeg'` | `'image/webp'` | Auto-falls back to JPEG if browser lacks WebP encoding. |
| `maxInputSizeBytes` | `number` | `20 * 1024 * 1024` | Raw pre-compression size guard (20 MB). |

Returns `PreparedBlobUpload`:
```ts
{
  data: Uint8Array;
  blob: Blob;
  mimeType: 'image/webp' | 'image/jpeg';
  originalName: string; // sanitized basename with .webp / .jpg
  width: number;
  height: number;
  sizeBytes: number;
}
```

### `uploadPreparedImage(url: string, prepared: PreparedBlobUpload, options?: UploadPreparedOptions): Promise<Response>`

Uploads a `PreparedBlobUpload` via `fetch()` as binary `FormData` (default) or raw binary body — never Base64.

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `method` | `'POST' \| 'PUT'` | `'POST'` | HTTP method. |
| `mode` | `'multipart' \| 'binary'` | `'multipart'` | `FormData` vs raw binary body with `Content-Type` header. |
| `fieldName` | `string` | `'file'` | `FormData` field name (multipart mode). |
| `headers` | `Record<string, string>` | `{}` | Extra request headers (e.g. `Authorization`). |
| `ownerId` | `string` | `undefined` | Sent as `ownerId` field or `X-Owner-Id` header. |
| `tags` | `string[]` | `undefined` | Sent as JSON string in multipart `tags` field. |
| `metadata` | `Record<string, unknown>` | `undefined` | Sent as JSON string in multipart `metadata` field. |
| `signal` | `AbortSignal` | `undefined` | Cancellation signal. |
| `credentials` | `RequestCredentials` | `undefined` | `fetch` credentials mode. |

---

## 3. `db-bucket/server` (Node.js / Edge)

Also re-exports everything from `db-bucket`.

### `new DbBucket<TContext = unknown>(config: DbBucketConfig<TContext>)`

| Config Key | Type | Default | Description |
| --- | --- | --- | --- |
| `adapter` | `DbBucketAdapter` | **required** | Storage adapter implementation. |
| `maxFileSizeBytes` | `number` | `524288` (512 KB) | Max decoded binary payload size. |
| `allowedMimeTypes` | `readonly AllowedImageMimeType[]` | all 4 raster types | Restrict accepted formats (e.g. `['image/webp']`). |
| `maxWidth` | `number` | `undefined` | Optional max pixel width extracted from binary header. |
| `maxHeight` | `number` | `undefined` | Optional max pixel height extracted from binary header. |
| `deduplicate` | `boolean` | `false` | Default deduplication by `(sha256, ownerId)`. |
| `verifyIntegrity` | `boolean` | `false` | Re-hashes stored bytes on `get()` / `serve()` cache miss. |
| `authorize` | `AuthorizeFn<TContext>` | `undefined` | Hook called on `get`, `getMetadata`, `serve`, `delete`. |
| `rateLimit` | `RateLimitHook<TContext>` | `undefined` | Hook called before decoding on `upload()`. |
| `idValidator` | `(id: string) => boolean` | UUID or ObjectId | Override accepted ID format. |
| `idGenerator` | `() => string` | `crypto.randomUUID` | Override generated IDs (e.g. MongoDB ObjectId hex). |
| `defaultCacheControl` | `string` | `'public, max-age=31536000, immutable'` | Default `Cache-Control` header on `serve()`. |

### `DbBucket` Methods

- **`upload(input: BinaryInput, options?: UploadOptions<TContext>): Promise<ImageMetadata>`** — Throws `RateLimitExceededError`, `PayloadTooLargeError`, `InvalidFileTypeError`, `ValidationError`.
- **`getMetadata(id: string, context?: TContext): Promise<ImageMetadata>`** — Does **not** load binary blob. Throws `ValidationError`, `NotFoundError`, `UnauthorizedError`.
- **`get(id: string, context?: TContext): Promise<ImageRecord>`** — Returns metadata + `data: Uint8Array`. Throws `ValidationError`, `NotFoundError`, `UnauthorizedError`, or `DbBucketError` (`INTEGRITY_CHECK_FAILED` if tampered and `verifyIntegrity: true`).
- **`serve(id: string, options?: ServeOptions, context?: TContext): Promise<Response>`** — Returns hardened Web `Response`. Checks `If-None-Match` against metadata `sha256` **before** calling `adapter.findById(id)`, returning `304 Not Modified` with zero blob reads on hit.
- **`query(options?: QueryOptions): Promise<QueryResult>`** — Validates options and delegates to `adapter.query()`. Never loads binary blobs.
- **`delete(id: string, context?: TContext): Promise<boolean>`** — Validates ID, checks metadata & `authorize(..., 'delete')`, then deletes.
- **`exportAll(options?: ExportAllOptions): AsyncGenerator<ImageRecord, void, unknown>`** — Streams full binary records via cursor pagination.
- **`migrateTo(writer: (record: ImageRecord) => Promise<void>, options?: MigrateBucketOptions): Promise<{ processed: number; totalBytes: number }>`** — Runs migration loop with `dryRun`, `batchSize`, and `onProgress`.

### Server Utility Exports

- **Magic Bytes:** `detectImageMimeType(bytes)`, `assertValidImageMagicBytes(bytes, allowedMimeTypes?)`, `extractImageDimensions(bytes, mimeType)`
- **Binary:** `toBinaryBytes(input, maxFileSizeBytes)`, `toBufferOrBytes(bytes)`
- **Crypto:** `computeSha256Hex(bytes)`, `generateId()`
- **Rate Limiter:** `createMemoryRateLimiter({ maxUploadsPerKey, windowMs })`
- **HTTP:**
  - `DEFAULT_CACHE_CONTROL` (`'public, max-age=31536000, immutable'`)
  - `DEFAULT_IMAGE_CSP` (`"default-src 'none'; img-src 'self'; sandbox"`)
  - `buildSecurityHeaders(record, { cacheControl?, disposition?, includeContentLength? })`
  - `getHeaderValue(headers, name)`
  - `matchesIfNoneMatch(sha256, ifNoneMatchHeader)`
  - `createImageResponse(record, options?)`
  - `writeNodeImageResponse(res, record, reqHeaders?, options?)`
- **Migrations:** `exportAllImages(adapter, options?)`, `migrateBucket(source, writer, options?)`
- **Adapter:** `InMemoryAdapter`

---

## 4. Database Adapter Subpaths

- **`db-bucket/adapters/mongodb`**: `MongoDBAdapter` (`{ collection, Binary? }`, method `ensureIndexes()`), `MongoDBAdapterOptions`, `MongoCollectionLike`, `BsonBinaryConstructor`.
- **`db-bucket/adapters/postgres`**: `PostgresAdapter` (`{ client, tableName? }`, method `ensureSchema()`), `POSTGRES_SCHEMA_SQL`, `getPostgresSchemaSql(tableName?)`, `PostgresAdapterOptions`, `PostgresClientLike`.
- **`db-bucket/adapters/sqlite`**: `SQLiteAdapter` (`{ db, tableName? }`, sync method `ensureSchema()`), `SQLITE_SCHEMA_SQL`, `getSqliteSchemaSql(tableName?)`, `SQLiteAdapterOptions`, `SQLiteDatabaseLike`, `SQLiteStatementLike`.
- **`db-bucket/adapters/prisma`**: `PrismaAdapter` (`{ model, serializeJsonFields? }`), `PRISMA_SCHEMA_SNIPPET`, `PrismaAdapterOptions`, `PrismaImageDelegateLike`.

---

## 5. Implementing a Custom Adapter

Implement the 6-method `DbBucketAdapter` interface (e.g. for MySQL, Drizzle, Turso/libSQL, or CockroachDB):

```ts
import type {
  DbBucketAdapter,
  ImageMetadata,
  ImageRecord,
  NormalizedQueryOptions,
  QueryResult,
} from 'db-bucket';

export class CustomAdapter implements DbBucketAdapter {
  async insert(record: ImageRecord): Promise<ImageMetadata> {
    // Persist record.data as a native binary column (BLOB / BYTEA / VARBINARY)
    // Return metadata WITHOUT data
  }
  async findById(id: string): Promise<ImageRecord | null> {
    // Fetch full row including binary data as Uint8Array
  }
  async findMetadataById(id: string): Promise<ImageMetadata | null> {
    // Explicitly EXCLUDE the binary data column!
  }
  async findByHash(sha256: string, ownerId?: string): Promise<ImageMetadata | null> {
    // Used when deduplicate: true — explicitly EXCLUDE data column!
  }
  async query(options: NormalizedQueryOptions): Promise<QueryResult> {
    // Filter by ownerId, mimeType, tags (all must match), cursor (id < cursor)
    // Order by id DESC, fetch options.limit + 1 rows, compute nextCursor
    // Explicitly EXCLUDE data column!
  }
  async delete(id: string): Promise<boolean> {
    // Delete row and return true if deleted
  }
}
```
