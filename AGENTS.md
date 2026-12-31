# AGENTS.md — AI Coding Agent Guide for `db-bucket`

Use these exact rules when integrating `db-bucket` in any TypeScript project. Do not invent exports, options, or SQL columns.

## Import Boundaries (Strict)

- `db-bucket` — Universal (types, errors, constants, validation helpers). Safe anywhere.
- `db-bucket/client` — **Browser only** (`prepareBlobUpload`, `uploadPreparedImage`). Requires `OffscreenCanvas` or DOM `<canvas>`. NEVER import in Server Components, API routes, or Node scripts.
- `db-bucket/server` — **Server / Edge only** (`DbBucket`, HTTP/crypto/magic-byte helpers, `createMemoryRateLimiter`, `InMemoryAdapter`). NEVER import in `'use client'` files or browser bundles.
- `db-bucket/adapters/mongodb` | `postgres` | `sqlite` | `prisma` — **Server only**. All peer deps (`mongodb`, `pg`, `better-sqlite3`, `@prisma/client`) are optional.

## Mandatory Security Rules

1. **Never bypass `DbBucket` serving helpers.** Always serve images via `bucket.serve(id, { request }, context)`, `createImageResponse()`, or `writeNodeImageResponse()` so `Content-Type` (magic-byte verified), `X-Content-Type-Options: nosniff`, `CSP: default-src 'none'; img-src 'self'; sandbox`, sanitized `Content-Disposition`, and `ETag`/`304` are attached.
2. **Never store Base64 strings.** Pass raw `File`, `Blob`, `Uint8Array`, `ArrayBuffer`, or `Buffer` to `bucket.upload()`. If a client sends a Data URL, pass it directly to `bucket.upload()` — it validates size pre-decode and converts to binary bytes immediately.
3. **Always derive `ownerId` from the authenticated server session**, never from client form fields or query params.
4. **Always use `cacheControl: 'private, max-age=3600'` (or `'private, no-cache'`) for private/authorized images** so CDNs and shared proxies do not cache one user's image for another user. The default is `public, max-age=31536000, immutable`.
5. **Always map `DbBucketError` to `err.statusCode`** (`400`, `403`, `404`, `413`, `415`, `429`) and include `Retry-After` on `RateLimitExceededError` when `err.retryAfterSeconds` is set.
6. **Always initialize schema/indexes once** (`await adapter.ensureSchema()` for Postgres, `adapter.ensureSchema()` sync for SQLite, `await adapter.ensureIndexes()` for MongoDB, or Prisma migration using `PRISMA_SCHEMA_SNIPPET`).
7. **Always use cursor pagination** (`bucket.query({ limit, cursor, ownerId, tags, mimeType })`). It excludes binary blobs automatically.

## Exact Method Signatures

```ts
// Browser (db-bucket/client)
prepareBlobUpload(file: File | Blob, options?: {
  maxDimension?: number;                // default: 800
  quality?: number;                     // default: 0.75
  preferredFormat?: 'image/webp' | 'image/jpeg'; // default: 'image/webp'
  maxInputSizeBytes?: number;           // default: 20 MB
}): Promise<PreparedBlobUpload>;

uploadPreparedImage(url: string, prepared: PreparedBlobUpload, options?: {
  method?: 'POST' | 'PUT';              // default: 'POST'
  mode?: 'multipart' | 'binary';        // default: 'multipart'
  fieldName?: string;                   // default: 'file'
  headers?: Record<string, string>;
  ownerId?: string;
  tags?: string[];
  metadata?: Record<string, unknown>;
  signal?: AbortSignal;
  credentials?: RequestCredentials;
}): Promise<Response>;

// Server (db-bucket/server)
new DbBucket<TContext>({
  adapter,                              // required DbBucketAdapter
  maxFileSizeBytes?: number,            // default: 512 * 1024
  allowedMimeTypes?: readonly ('image/jpeg' | 'image/png' | 'image/webp' | 'image/gif')[],
  maxWidth?: number,
  maxHeight?: number,
  deduplicate?: boolean,                // default: false
  verifyIntegrity?: boolean,            // default: false
  authorize?: (record: ImageMetadata, context: TContext | undefined, action: 'get' | 'delete' | 'serve') => boolean | Promise<boolean>,
  rateLimit?: (key: string, context: TContext | undefined) => boolean | { allowed: boolean; retryAfterSeconds?: number } | Promise<...>,
  idValidator?: (id: string) => boolean,
  idGenerator?: () => string,
  defaultCacheControl?: string,         // default: 'public, max-age=31536000, immutable'
});

bucket.upload(input: BinaryInput, options?: UploadOptions<TContext>): Promise<ImageMetadata>;
bucket.getMetadata(id: string, context?: TContext): Promise<ImageMetadata>;
bucket.get(id: string, context?: TContext): Promise<ImageRecord>;
bucket.serve(id: string, options?: ServeOptions, context?: TContext): Promise<Response>;
bucket.query(options?: QueryOptions): Promise<QueryResult>;
bucket.delete(id: string, context?: TContext): Promise<boolean>;
bucket.exportAll(options?: ExportAllOptions): AsyncGenerator<ImageRecord, void, unknown>;
bucket.migrateTo(writer: (record: ImageRecord) => Promise<void>, options?: MigrateBucketOptions): Promise<{ processed: number; totalBytes: number }>;
```

## Exact Adapter Constructors

- `new MongoDBAdapter({ collection, Binary? })` -> `await adapter.ensureIndexes()`
- `new PostgresAdapter({ client, tableName? })` -> `await adapter.ensureSchema()` (`POSTGRES_SCHEMA_SQL`, `getPostgresSchemaSql(tableName?)`)
- `new SQLiteAdapter({ db, tableName? })` -> `adapter.ensureSchema()` (`SQLITE_SCHEMA_SQL`, `getSqliteSchemaSql(tableName?)`)
- `new PrismaAdapter({ model, serializeJsonFields? })` (`PRISMA_SCHEMA_SNIPPET`) — note: `serializeJsonFields: true` skips DB-level `tags` filtering on SQLite
- `new InMemoryAdapter()` (exported from `db-bucket/server`)

## Full Reference Docs

Read `llms-full.txt` (in `node_modules/db-bucket/llms-full.txt` or repo root) for complete schemas, error tables, framework recipes (Next.js, Express, SvelteKit, Remix, Nuxt, Hono), and S3/R2 migration code.
