<p align="center">
  <img src="https://raw.githubusercontent.com/Alakatraz1/db-bucket/main/.github/assets/banner.svg" alt="db-bucket — Secure, Zero-Bucket Database Image Storage for TypeScript" width="100%" />
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/db-bucket"><img src="https://img.shields.io/npm/v/db-bucket?style=flat-square&color=22c55e" alt="npm version" /></a>
  <a href="https://www.npmjs.com/package/db-bucket"><img src="https://img.shields.io/npm/dm/db-bucket?style=flat-square&color=38bdf8" alt="npm downloads" /></a>
  <a href="https://github.com/Alakatraz1/db-bucket/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/Alakatraz1/db-bucket/ci.yml?style=flat-square&label=CI" alt="CI status" /></a>
  <img src="https://img.shields.io/badge/dependencies-0-a78bfa?style=flat-square" alt="Zero runtime dependencies" />
  <img src="https://img.shields.io/badge/TypeScript-strict-3178c6?style=flat-square" alt="Strict TypeScript" />
  <a href="https://github.com/Alakatraz1/db-bucket/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-f59e0b?style=flat-square" alt="MIT License" /></a>
</p>

<p align="center">
  <a href="#why-db-bucket">Why db-bucket?</a> &bull;
  <a href="#quick-start">Quick Start</a> &bull;
  <a href="#security-shields">Security</a> &bull;
  <a href="#database-adapters">Adapters</a> &bull;
  <a href="#api-reference">API</a> &bull;
  <a href="#migrating-to-s3--cloudflare-r2">S3/R2 Migration</a>
</p>

---

**`db-bucket`** is a framework-agnostic, **zero-dependency** TypeScript package that compresses, validates, stores, queries, and serves images directly inside your existing database as **native binary blobs** (`BSON BinData`, `BYTEA`, `BLOB`, Prisma `Bytes`) — never Base64 strings and with zero external object storage buckets required.

Works cleanly with **Next.js (App Router / Pages)**, **Express**, **SvelteKit**, **Nuxt**, **Remix**, **Hono**, and Edge runtimes.

## Documentation & AI Agent Support

Full guides ship right inside the repo **and** inside `node_modules/db-bucket/` so both humans and AI coding agents (Cursor, Claude Code, Antigravity, Copilot, Windsurf) get exact, hallucination-free integrations:

| Guide | What It Covers |
| --- | --- |
| [Getting Started](./docs/getting-started.md) | Mental model, install, Browser/Node/Edge import matrix, 60-second `InMemoryAdapter` setup |
| [API Reference](./docs/api-reference.md) | Every export, option, default, error class, validation helper, and custom `DbBucketAdapter` guide |
| [Database Adapters](./docs/adapters.md) | Production setups, indexes, and SQL/Prisma schemas for MongoDB, PostgreSQL, SQLite, and Prisma |
| [Framework Guides](./docs/frameworks.md) | Copy-paste recipes for Next.js App Router, Express, SvelteKit, Remix, Nuxt/Nitro, and Hono |
| [Security Guide](./docs/security.md) | 7 defense-in-depth shields, private image caching warning, Redis/Upstash rate limiting, RBAC patterns |
| [Pagination & Migration](./docs/migration.md) | Cursor pagination cookbook and zero-downtime migration to AWS S3 or Cloudflare R2 |
| [`AGENTS.md`](./AGENTS.md) | Strict import boundaries, mandatory security checklist, and canonical signatures for AI agents |
| [`llms.txt`](./llms.txt) / [`llms-full.txt`](./llms-full.txt) | Standard `llmstxt.org` index and single-file complete LLM context pack |

> **Using an AI coding agent?** Tell it: *"Read `node_modules/db-bucket/llms-full.txt` and `node_modules/db-bucket/AGENTS.md`, then integrate `db-bucket` into this project."*

## Why `db-bucket`?

| Feature | `db-bucket` | Base64 in DB | S3 / Cloudflare R2 |
| --- | :---: | :---: | :---: |
| Zero extra cloud setup (IAM, CORS, buckets) | **Yes** | Yes | No |
| Native binary storage (no +33% text bloat) | **Yes** | No | Yes |
| Metadata-only list queries (never loads blobs) | **Yes** | Rarely | N/A |
| Magic-byte validation + SVG XSS blocking | **Built in** | Manual | Manual |
| Client WebP compression + EXIF/GPS stripping | **Built in** | Manual | Manual |
| Zero-blob `304 Not Modified` ETag caching | **Built in** | Manual | Via CDN |
| Best scale target | **< 1–5 GB images** | Prototypes only | Unlimited / video |

## Architecture

<p align="center">
  <img src="https://raw.githubusercontent.com/Alakatraz1/db-bucket/main/.github/assets/architecture.svg" alt="db-bucket binary upload, validation, storage, and hardened serving pipeline" width="100%" />
</p>

## Installation

```bash
npm install db-bucket
```

Install only the database driver you already use — all `peerDependencies` are marked **optional**:

```bash
npm install mongodb        # MongoDBAdapter
npm install pg             # PostgresAdapter
npm install better-sqlite3 # SQLiteAdapter
npm install @prisma/client # PrismaAdapter
```

## Subpath Exports

| Import Path | Environment | Purpose |
| --- | --- | --- |
| `db-bucket` | Universal | Shared types, constants, typed error classes, and validation/sanitization helpers |
| `db-bucket/client` | Browser | `prepareBlobUpload` (Canvas resize, WebP/JPEG, EXIF strip) & `uploadPreparedImage` |
| `db-bucket/server` | Node / Edge | `DbBucket`, magic-byte check, pre-decode binary guard, SHA-256, HTTP headers, rate limiter, migrations |
| `db-bucket/adapters/mongodb` | Node | `MongoDBAdapter` (native BSON `Binary` + `{ data: 0 }` projections) |
| `db-bucket/adapters/postgres` | Node | `PostgresAdapter` (parameterized `$1..$n` SQL + `BYTEA` + schema helper) |
| `db-bucket/adapters/sqlite` | Node | `SQLiteAdapter` (parameterized `?` SQL + `BLOB` + `json_each` tag filtering) |
| `db-bucket/adapters/prisma` | Node | `PrismaAdapter` (Prisma `Bytes` + explicit `select` omitting `data`) |

## Security Shields

Every upload and response is hardened **server-side** (client checks are never trusted alone):

| Threat | Protection | Server Enforcement |
| --- | --- | --- |
| **MIME Spoofing & Stored XSS** | Magic-byte validation | Inspects raw binary signatures (`JPEG`, `PNG`, `WebP`, `GIF`); **blocks SVG, XML, HTML, PHP** by default |
| **DoS / Memory Exhaustion** | Pre-decode size & rate limits | Default `512 KB` cap checked *before* decoding Base64 or reading `Blob`; optional `maxWidth`/`maxHeight` + `rateLimit` hook |
| **Storage Bloat** | Zero Base64 storage | Strips Data URL prefixes and converts immediately to raw `Uint8Array` / `Buffer` before DB inserts |
| **XSS / Clickjacking / Sniffing** | Hardened HTTP headers | Always attaches `Content-Type` (from magic bytes), `X-Content-Type-Options: nosniff`, `CSP: default-src 'none'; img-src 'self'; sandbox`, and sanitized `Content-Disposition` |
| **Header / Path Traversal** | Filename sanitization | Strips `../`, backslashes, quotes, semicolons, CRLF (`\r\n`), and control characters |
| **NoSQL / SQL / Proto Pollution** | Strict validation & sanitization | UUID/ObjectId ID regex checks, parameterized SQL (`$1`, `?`), validated table names, recursive stripping of `__proto__`, `constructor`, `prototype`, `$`, and dot-path keys |
| **Tampering & IDOR** | SHA-256 + authorization hook | Computes SHA-256 for `ETag`, optional `deduplicate` / `verifyIntegrity`, and `authorize(record, ctx, action)` on `get`, `getMetadata`, `serve`, and `delete` |

## Quick Start

### Next.js App Router

#### 1. Configure a shared bucket (`lib/bucket.ts`)

```ts
import { Pool } from 'pg';
import { DbBucket, createMemoryRateLimiter } from 'db-bucket/server';
import { PostgresAdapter } from 'db-bucket/adapters/postgres';

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

export const bucket = new DbBucket<{ userId: string }>({
  adapter: new PostgresAdapter({ client: pool }),
  maxFileSizeBytes: 512 * 1024, // 512 KB default
  deduplicate: true,
  verifyIntegrity: true,
  rateLimit: createMemoryRateLimiter({ maxUploadsPerKey: 20, windowMs: 60_000 }),
  authorize: (record, ctx, action) => {
    if (action === 'serve') return true; // or restrict private images by ownerId
    return record.ownerId === ctx?.userId;
  },
});
```

#### 2. Upload Route (`app/api/images/route.ts`)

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
      ownerId: 'user-123', // derive from your authenticated session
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

#### 3. Serve Route (`app/api/images/[id]/route.ts`)

```ts
import { NextRequest, NextResponse } from 'next/server';
import { DbBucketError } from 'db-bucket';
import { bucket } from '@/lib/bucket';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    // Checks If-None-Match against SHA-256 ETag BEFORE loading binary blob!
    return await bucket.serve(id, { request: req });
  } catch (err) {
    if (err instanceof DbBucketError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    throw err;
  }
}
```

#### 4. Client Compression & Upload (`components/AvatarUpload.tsx`)

```ts
'use client';
import { prepareBlobUpload, uploadPreparedImage } from 'db-bucket/client';

export async function onFileSelected(file: File) {
  // Downscales to max 800px, converts to WebP (JPEG fallback), strips EXIF/GPS.
  const prepared = await prepareBlobUpload(file, { maxDimension: 800, quality: 0.75 });
  const res = await uploadPreparedImage('/api/images', prepared, { tags: ['avatar'] });
  return res.json();
}
```

### Express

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

## Database Adapters

<details>
<summary><strong>MongoDB (<code>db-bucket/adapters/mongodb</code>)</strong></summary>

Stores raw bytes as native BSON `Binary` (`BinData` subtype `0`) and strictly applies `{ projection: { data: 0 } }` on metadata lookups and `query()`.

```ts
import { MongoClient, Binary } from 'mongodb';
import { MongoDBAdapter } from 'db-bucket/adapters/mongodb';

const adapter = new MongoDBAdapter({
  collection: client.db('app').collection('db_bucket_images'),
  Binary, // optional: Buffer is also encoded natively as BSON BinData
});

await adapter.ensureIndexes();
```

</details>

<details>
<summary><strong>PostgreSQL (<code>db-bucket/adapters/postgres</code>)</strong></summary>

Uses strictly parameterized `$1..$n` SQL queries and native `BYTEA`. Run `POSTGRES_SCHEMA_SQL` once in your migrations (or call `adapter.ensureSchema()`).

```sql
CREATE TABLE IF NOT EXISTS db_bucket_images (
  id TEXT PRIMARY KEY,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 CHAR(64) NOT NULL,
  original_name TEXT NOT NULL,
  width INTEGER,
  height INTEGER,
  owner_id TEXT,
  tags TEXT[] NOT NULL DEFAULT '{}',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  data BYTEA NOT NULL
);
```

```ts
import { Pool } from 'pg';
import { PostgresAdapter, POSTGRES_SCHEMA_SQL } from 'db-bucket/adapters/postgres';

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const adapter = new PostgresAdapter({ client: pool });
await adapter.ensureSchema();
```

</details>

<details>
<summary><strong>SQLite (<code>db-bucket/adapters/sqlite</code>)</strong></summary>

Uses strictly parameterized `?` SQL queries, native `BLOB` storage, and safe `json_each` tag filtering. Works directly with `better-sqlite3`.

```ts
import Database from 'better-sqlite3';
import { SQLiteAdapter, SQLITE_SCHEMA_SQL } from 'db-bucket/adapters/sqlite';

const db = new Database('app.db');
const adapter = new SQLiteAdapter({ db });
adapter.ensureSchema();
```

</details>

<details>
<summary><strong>Prisma (<code>db-bucket/adapters/prisma</code>)</strong></summary>

Stores raw bytes in a `Bytes` column and passes an explicit `select` excluding `data` on all metadata/query operations.

```prisma
model DbBucketImage {
  id           String   @id
  mimeType     String
  sizeBytes    Int
  sha256       String
  originalName String
  width        Int?
  height       Int?
  ownerId      String?
  tags         String[]
  metadata     Json
  data         Bytes
  createdAt    DateTime @default(now())
  updatedAt    DateTime @updatedAt

  @@index([sha256, ownerId])
  @@index([ownerId, createdAt])
  @@index([mimeType])
}
```

```ts
import { PrismaClient } from '@prisma/client';
import { PrismaAdapter } from 'db-bucket/adapters/prisma';

const prisma = new PrismaClient();
const adapter = new PrismaAdapter({ model: prisma.dbBucketImage });
```

</details>

## API Reference

### `DbBucket` Methods

| Method | Loads Binary Blob? | Description |
| --- | :---: | --- |
| `upload(input, options?)` | Write | Validates magic bytes, size, dimensions, rate limit, hashes SHA-256, deduplicates if enabled, and stores raw binary |
| `getMetadata(id, context?)` | **No** | Fetches metadata only after ID validation & authorization hook |
| `get(id, context?)` | Yes | Fetches full `ImageRecord` (metadata + `Uint8Array` `data`) with optional integrity verification |
| `serve(id, options?, context?)` | **Only on miss** | Returns Web `Response` with security headers; returns `304 Not Modified` *before* loading blob when `ETag` matches |
| `query(options?)` | **No** | Cursor-paginated metadata query filtered by `ownerId`, `tags`, `mimeType`, `limit`, `cursor` |
| `delete(id, context?)` | **No** | Validates ID, runs authorization hook, and deletes the record |
| `exportAll(options?)` | Streamed | Async generator yielding full records in cursor-paginated batches |
| `migrateTo(writer, options?)` | Streamed | Migrates every stored image to an external destination writer with progress callbacks |

### Typed Error Classes

| Error Class | HTTP Status | Error Code |
| --- | :---: | --- |
| `DbBucketError` | custom | base class |
| `ValidationError` | `400` | `VALIDATION_ERROR` |
| `UnauthorizedError` | `403` | `UNAUTHORIZED` |
| `NotFoundError` | `404` | `NOT_FOUND` |
| `PayloadTooLargeError` | `413` | `PAYLOAD_TOO_LARGE` |
| `InvalidFileTypeError` | `415` | `INVALID_FILE_TYPE` |
| `RateLimitExceededError` | `429` | `RATE_LIMIT_EXCEEDED` |

## Migrating to S3 / Cloudflare R2

`db-bucket` is ideal for **MVPs, internal tools, SaaS avatars, receipts, and compact product catalogs** (roughly `< 1–5 GB` of compressed images). When your app outgrows database storage, migrate out cleanly without downtime:

```ts
for await (const image of bucket.exportAll({ batchSize: 50 })) {
  await r2.putObject({ Key: image.id, Body: image.data, ContentType: image.mimeType });
}

// Or with progress tracking:
const stats = await bucket.migrateTo(
  async (img) => {
    await s3Upload(img.id, img.data, img.mimeType);
  },
  { batchSize: 50, onProgress: console.log },
);
```

### When to move to dedicated object storage
- Stored images exceed **~20–30% of your total database size** or inflate backup times/costs.
- You need **high-bandwidth global CDN delivery** directly without hitting your app server.
- You store **large media** (RAW photos, >2 MB files, audio, or video).

## License

MIT &copy; [Sumit Kumar Dubey](https://github.com/Alakatraz1)
