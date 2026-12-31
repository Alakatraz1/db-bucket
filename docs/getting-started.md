# Getting Started with `db-bucket`

`db-bucket` lets you compress, validate, store, query, and serve images directly inside your existing database as **native binary blobs** (`BSON BinData`, `BYTEA`, `BLOB`, Prisma `Bytes`) — never Base64 text, with zero external S3/R2 buckets and zero runtime dependencies.

## Mental Model

```text
Browser (db-bucket/client)
  └─ prepareBlobUpload(file)
       • Validates image/* & rejects SVG
       • Resizes proportionally (default maxDimension: 800px)
       • Re-encodes to WebP (JPEG fallback) at quality 0.75
       • Strips EXIF/GPS metadata via Canvas re-encoding
       • Returns raw binary Uint8Array + Blob
  └─ uploadPreparedImage(url, prepared)
       • Sends binary FormData (default) or raw binary body

Server (db-bucket/server + db-bucket/adapters/*)
  └─ bucket.upload(input, options)
       • Checks rateLimit hook
       • Enforces maxFileSizeBytes (default 512 KB) BEFORE decoding Base64 / reading Blob
       • Converts Data URL / Base64 / Blob / Buffer -> raw Uint8Array
       • Verifies file signature magic bytes (JPEG, PNG, WebP, GIF; blocks SVG/HTML/PHP/XML)
       • Extracts dimensions & checks optional maxWidth / maxHeight
       • Computes SHA-256 hash & sanitizes filename, tags, metadata, ownerId
       • Optional deduplication via findByHash(sha256, ownerId)
       • Inserts native binary blob via adapter
  └─ bucket.query(options)
       • Cursor-paginated metadata query — NEVER loads binary blobs
  └─ bucket.serve(id, options, context)
       • Validates ID format (UUID or ObjectId)
       • Fetches metadata only & runs authorize(meta, ctx, 'serve')
       • Checks If-None-Match against SHA-256 ETag -> returns 304 WITHOUT loading blob
       • On cache miss, fetches binary blob & returns Response with hardened security headers
```

## Installation

```bash
npm install db-bucket
```

Install only the database driver you already use. All `peerDependencies` are **optional**:

| Adapter | Peer Dependency |
| --- | --- |
| `MongoDBAdapter` | `mongodb >=5.0.0` |
| `PostgresAdapter` | `pg >=8.0.0` |
| `SQLiteAdapter` | `better-sqlite3 >=9.0.0` |
| `PrismaAdapter` | `@prisma/client >=5.0.0` |

**Runtime requirement:** Node.js `>=18.0.0` (uses standard Web Crypto `globalThis.crypto.subtle` and Web `Response`/`Headers`/`Blob`).

## Subpath Import Matrix

| Import Path | Browser | Node.js | Edge (Workers/Vercel) |
| --- | :---: | :---: | :---: |
| `db-bucket` | Yes | Yes | Yes |
| `db-bucket/client` | **Yes (only)** | No | No |
| `db-bucket/server` | No | Yes | Yes |
| `db-bucket/adapters/mongodb` | No | Yes | No |
| `db-bucket/adapters/postgres` | No | Yes | Driver-dependent |
| `db-bucket/adapters/sqlite` | No | Yes | No |
| `db-bucket/adapters/prisma` | No | Yes | Prisma Accelerate/driver |

> **Important:** Never import `db-bucket/server` or `db-bucket/adapters/*` into client/browser bundles (`'use client'` components in Next.js, browser code in SvelteKit/Nuxt/Remix). Never call `prepareBlobUpload` on the server — it requires `OffscreenCanvas` or DOM `<canvas>`.

## 60-Second Prototype (Zero Database Needed)

Use `InMemoryAdapter` to test your upload, query, and serve flows locally before attaching PostgreSQL, MongoDB, SQLite, or Prisma:

```ts
import { DbBucket, InMemoryAdapter } from 'db-bucket/server';

const bucket = new DbBucket({
  adapter: new InMemoryAdapter(),
  maxFileSizeBytes: 512 * 1024, // 512 KB
  deduplicate: true,
});

// Upload any Blob, File, Uint8Array, ArrayBuffer, or Data URL/Base64 string
const meta = await bucket.upload(file, {
  originalName: 'avatar.png',
  ownerId: 'user-123',
  tags: ['avatar'],
  metadata: { alt: 'Profile picture' },
});

console.log(meta.id, meta.mimeType, meta.sizeBytes, meta.sha256);

// Serve as a hardened Web Standard Response (handles 304 Not Modified automatically)
const response = await bucket.serve(meta.id, { request });

// List metadata without loading binary blobs
const page = await bucket.query({ ownerId: 'user-123', tags: ['avatar'], limit: 20 });
console.log(page.items, page.nextCursor);
```

## Next Steps

- [Adapters Guide](./adapters.md) — Production setup & schemas for MongoDB, PostgreSQL, SQLite, and Prisma.
- [Framework Integration Guides](./frameworks.md) — Copy-paste setups for Next.js App Router, Express, SvelteKit, Remix, Nuxt, and Hono.
- [Security Guide](./security.md) — Threat model, private image caching warning, distributed Redis rate limiting, and RBAC patterns.
- [API Reference](./api-reference.md) — Every class, method, option, constant, helper, and custom adapter contract.
- [Pagination & S3/R2 Migration](./migration.md) — Cursor pagination cookbook and zero-downtime migration scripts.
