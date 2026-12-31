# `db-bucket`

**Secure, zero-bucket database image storage for TypeScript.**

Compress, validate, store, query, and serve images directly inside your existing database as **native binary blobs** (`BSON BinData`, `BYTEA`, `BLOB`, Prisma `Bytes`) — never Base64 strings, zero S3/R2 buckets required, and **zero runtime dependencies**.

Works everywhere: **Next.js (App Router / Pages)**, **Express**, **SvelteKit**, **Nuxt**, **Remix**, and Edge runtimes.

---

## Subpath Exports

| Import | Purpose |
| --- | --- |
| `db-bucket` | Shared types, error classes, constants, and validation/sanitization helpers |
| `db-bucket/client` | Browser-only Canvas compression, WebP conversion, EXIF stripping, upload helper |
| `db-bucket/server` | `DbBucket` core class, magic-byte validation, SHA-256 hashing, HTTP headers, rate limiting, migrations |
| `db-bucket/adapters/mongodb` | `MongoDBAdapter` (native BSON `Binary` + `{ data: 0 }` projections) |
| `db-bucket/adapters/postgres` | `PostgresAdapter` (parameterized `$1` queries + `BYTEA` + `POSTGRES_SCHEMA_SQL`) |
| `db-bucket/adapters/sqlite` | `SQLiteAdapter` (parameterized `?` queries + `BLOB` + `SQLITE_SCHEMA_SQL`) |
| `db-bucket/adapters/prisma` | `PrismaAdapter` (Prisma `Bytes` + explicit `select` excluding `data`) |

---

## Security Built In (Server-Side)

1. **Magic-Byte Validation (Anti-MIME Spoofing)** — Inspects raw binary signatures (`JPEG`, `PNG`, `WebP`, `GIF`), ignores client `file.type`/extensions, and **blocks SVG/XML/HTML/PHP by default** to stop stored XSS.
2. **Pre-Decode Size & Rate Limits (Anti-DoS)** — Default `512 KB` limit checked *before* decoding Base64 or reading `Blob` buffers, plus optional `maxWidth`/`maxHeight` and pluggable `rateLimit` hook (`createMemoryRateLimiter` included).
3. **Zero Base64 Storage** — Data URLs and Base64 inputs are stripped and decoded immediately to raw `Uint8Array` / `Buffer` bytes before reaching any adapter.
4. **Hardened Serving Headers** — Every `serve(id)` / `createImageResponse()` response sets:
   - `Content-Type` (strictly from verified magic bytes)
   - `X-Content-Type-Options: nosniff`
   - `Content-Security-Policy: default-src 'none'; img-src 'self'; sandbox`
   - `Content-Disposition: inline; filename="<sanitized>"` (strips `../`, quotes, CRLF, control chars)
   - `Cache-Control: public, max-age=31536000, immutable` + `ETag` (SHA-256) with `304 Not Modified` *before* loading the binary blob!
5. **Injection & ID Validation** — Strict UUID/ObjectId validation before DB access, parameterized SQL (`$1`, `?`), validated table identifiers, and recursive stripping of `__proto__`, `constructor`, `prototype`, `$`-prefixed, and dot-path keys in metadata and tags.
6. **SHA-256 Integrity & Deduplication** — Automatic hashing for `ETag`, optional `deduplicate: true`, and optional `verifyIntegrity: true`.
7. **Authorization Hook (Anti-IDOR)** — Optional `authorize(record, context, action)` callback on `get`, `getMetadata`, `serve`, and `delete`.

---

## Install

```bash
npm install db-bucket
# Install only the driver you already use (all peerDeps are optional):
# npm install mongodb | pg | better-sqlite3 | @prisma/client
```

---

## Quick Start: Next.js App Router

### 1. Shared Bucket Instance (`lib/bucket.ts`)

```ts
import { Pool } from 'pg';
import { DbBucket, createMemoryRateLimiter } from 'db-bucket/server';
import { PostgresAdapter, POSTGRES_SCHEMA_SQL } from 'db-bucket/adapters/postgres';

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
// Run POSTGRES_SCHEMA_SQL once in your migration script.

export const bucket = new DbBucket<{ userId: string }>({
  adapter: new PostgresAdapter({ client: pool }),
  maxFileSizeBytes: 512 * 1024, // 512 KB
  deduplicate: true,
  verifyIntegrity: true,
  rateLimit: createMemoryRateLimiter({ maxUploadsPerKey: 20, windowMs: 60_000 }),
  authorize: (record, ctx, action) => {
    if (action === 'serve') return true; // or restrict private images to owner
    return record.ownerId === ctx?.userId;
  },
});
```

### 2. Upload Route Handler (`app/api/images/route.ts`)

```ts
import { NextRequest, NextResponse } from 'next/server';
import { DbBucketError } from 'db-bucket';
import { bucket } from '@/lib/bucket';

export async function POST(req: NextRequest) {
  try {
    const form = await req.formData();
    const file = form.get('file');
    if (!(file instanceof File)) {
      return NextResponse.json({ error: 'Missing file' }, { status: 400 });
    }

    const meta = await bucket.upload(file, {
      originalName: file.name,
      ownerId: 'user-123', // derive from your auth session
      tags: ['avatar'],
      metadata: { source: 'web' },
    });

    return NextResponse.json(meta, { status: 201 });
  } catch (err) {
    if (err instanceof DbBucketError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.statusCode });
    }
    throw err;
  }
}
```

### 3. Serve Route Handler (`app/api/images/[id]/route.ts`)

```ts
import { NextRequest, NextResponse } from 'next/server';
import { DbBucketError } from 'db-bucket';
import { bucket } from '@/lib/bucket';

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    return await bucket.serve(id, { request: req });
  } catch (err) {
    if (err instanceof DbBucketError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    throw err;
  }
}
```

### 4. Client Compression & Upload (`components/AvatarUpload.tsx`)

```ts
'use client';
import { prepareBlobUpload, uploadPreparedImage } from 'db-bucket/client';

async function onFileSelected(file: File) {
  // Resizes to max 800px, converts to WebP (JPEG fallback), strips EXIF/GPS metadata.
  const prepared = await prepareBlobUpload(file, { maxDimension: 800, quality: 0.75 });
  const res = await uploadPreparedImage('/api/images', prepared, { tags: ['avatar'] });
  return res.json();
}
```

---

## Quick Start: Express

```ts
import express from 'express';
import { MongoClient, Binary } from 'mongodb';
import { DbBucket, writeNodeImageResponse } from 'db-bucket/server';
import { MongoDBAdapter } from 'db-bucket/adapters/mongodb';

const client = await new MongoClient(process.env.MONGO_URL!).connect();
const adapter = new MongoDBAdapter({
  collection: client.db('app').collection('db_bucket_images'),
  Binary,
});
await adapter.ensureIndexes();

const bucket = new DbBucket({ adapter });
const app = express();

app.get('/images/:id', async (req, res, next) => {
  try {
    const record = await bucket.get(req.params.id);
    writeNodeImageResponse(res, record, req.headers);
  } catch (err) {
    next(err);
  }
});
```

---

## Cursor Pagination & Migrating to S3 / Cloudflare R2

Metadata queries **never load binary blobs** (`{ data: 0 }` in MongoDB, explicit column lists in SQL, explicit `select` in Prisma):

```ts
const page = await bucket.query({
  ownerId: 'user-123',
  tags: ['product'],
  mimeType: 'image/webp',
  limit: 20,
  cursor: previousCursor,
});
```

When your app outgrows database storage, stream every image out with zero downtime:

```ts
for await (const image of bucket.exportAll({ batchSize: 50 })) {
  await r2.putObject({ Key: image.id, Body: image.data, ContentType: image.mimeType });
}

// Or use the built-in helper:
const stats = await bucket.migrateTo(async (img) => {
  await s3Upload(img.id, img.data, img.mimeType);
}, { onProgress: console.log });
```

### When to Migrate to Object Storage (S3 / Cloudflare R2)

`db-bucket` is ideal for **MVPs, internal tools, SaaS avatars, receipts, and small catalogs** (roughly `< 1–5 GB` of compressed images). Move to S3 / Cloudflare R2 + CDN when:

- Stored images start exceeding **~20–30% of your database size** or inflate backup times/costs.
- You need **high-bandwidth global CDN delivery** directly without hitting your app server.
- You store **large media** (RAW photos, >2 MB files, audio, or video).

---

## License

MIT © Sumit Kumar Dubey
