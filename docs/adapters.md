# Database Adapters Guide

All adapters accept structural driver interfaces (no hard runtime imports), store **raw native binary bytes**, and strictly exclude the binary column on `findMetadataById()`, `findByHash()`, and `query()`.

---

## MongoDB (`db-bucket/adapters/mongodb`)

Stores images as native **BSON `Binary` (`BinData` subtype `0`)** and applies `{ projection: { data: 0 } }` on all metadata lookups and list queries.

```ts
import { MongoClient, Binary } from 'mongodb';
import { DbBucket } from 'db-bucket/server';
import { MongoDBAdapter } from 'db-bucket/adapters/mongodb';

const client = await new MongoClient(process.env.MONGO_URL!).connect();
const collection = client.db('app').collection('db_bucket_images');

const adapter = new MongoDBAdapter({
  collection,
  Binary, // recommended: wraps Uint8Array explicitly as BSON Binary subtype 0
});

// Creates indexes on (sha256, ownerId), (ownerId, createdAt), tags, mimeType, createdAt
await adapter.ensureIndexes();

export const bucket = new DbBucket({ adapter });
```

### Production Notes
- If you omit `Binary`, Node.js `Buffer` is passed directly, which the official MongoDB driver also encodes natively as BSON `BinData` subtype `0`.
- MongoDB's hard document limit is **16 MB**; keep `maxFileSizeBytes` well below that (default `512 KB` is ideal).
- If you prefer 24-char ObjectId strings instead of UUID v4, pass `idGenerator: () => new ObjectId().toHexString()` — `isValidId` accepts both UUIDs and 24-char hex ObjectIds automatically.

---

## PostgreSQL (`db-bucket/adapters/postgres`)

Uses strictly parameterized **`$1..$n`** queries and native **`BYTEA`** binary storage with a GIN index on `tags`.

```ts
import { Pool } from 'pg';
import { DbBucket } from 'db-bucket/server';
import {
  PostgresAdapter,
  POSTGRES_SCHEMA_SQL,
  getPostgresSchemaSql,
} from 'db-bucket/adapters/postgres';

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const adapter = new PostgresAdapter({
  client: pool,
  tableName: 'db_bucket_images', // validated against /^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/
});

// Run once during startup or in a migration file:
await adapter.ensureSchema();
// Or use POSTGRES_SCHEMA_SQL / getPostgresSchemaSql('custom_table') in your migration tool.

export const bucket = new DbBucket({ adapter });
```

### Schema (`POSTGRES_SCHEMA_SQL`)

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
CREATE INDEX IF NOT EXISTS idx_db_bucket_images_sha256 ON db_bucket_images (sha256, owner_id);
CREATE INDEX IF NOT EXISTS idx_db_bucket_images_owner_created ON db_bucket_images (owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_db_bucket_images_tags ON db_bucket_images USING GIN (tags);
CREATE INDEX IF NOT EXISTS idx_db_bucket_images_mime ON db_bucket_images (mime_type);
```

### Production Notes
- PostgreSQL automatically compresses/out-of-line stores large `BYTEA` values using **TOAST**, keeping metadata scans fast even with large binary columns.
- Works seamlessly with managed Postgres (Neon, Supabase, RDS, Railway, Render).

---

## SQLite (`db-bucket/adapters/sqlite`)

Uses strictly parameterized **`?`** queries, native **`BLOB`** storage, and safe `json_each(tags)` filtering. Designed for `better-sqlite3`.

```ts
import Database from 'better-sqlite3';
import { DbBucket } from 'db-bucket/server';
import { SQLiteAdapter, SQLITE_SCHEMA_SQL } from 'db-bucket/adapters/sqlite';

const db = new Database('app.db');
db.pragma('journal_mode = WAL'); // recommended for concurrent reads/writes

const adapter = new SQLiteAdapter({
  db,
  tableName: 'db_bucket_images', // validated identifier
});

adapter.ensureSchema(); // synchronous (matches better-sqlite3)

export const bucket = new DbBucket({ adapter });
```

### Production Notes
- `SQLITE_SCHEMA_SQL` stores `created_at` and `updated_at` as epoch integers (`INTEGER`) and `tags`/`metadata` as JSON `TEXT`.
- Tag filtering uses `EXISTS (SELECT 1 FROM json_each(tags) WHERE value = ?)` — requires SQLite's built-in JSON1 extension (enabled by default in modern SQLite / `better-sqlite3`).

---

## Prisma (`db-bucket/adapters/prisma`)

Stores binary images in a Prisma **`Bytes`** field and explicitly passes `select` omitting `data` on `insert()`, `findMetadataById()`, `findByHash()`, and `query()`.

### Prisma Schema (PostgreSQL / CockroachDB / MongoDB)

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
import { DbBucket } from 'db-bucket/server';
import { PrismaAdapter } from 'db-bucket/adapters/prisma';

const prisma = new PrismaClient();
export const bucket = new DbBucket({
  adapter: new PrismaAdapter({ model: prisma.dbBucketImage }),
});
```

### Prisma on SQLite (`serializeJsonFields: true`)

Because SQLite Prisma schemas do not support `String[]` or `Json` natively in older versions, store `tags` and `metadata` as `String` and enable `serializeJsonFields: true`:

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
  tags         String   // JSON string array
  metadata     String   // JSON object string
  data         Bytes
  createdAt    DateTime @default(now())
  updatedAt    DateTime @updatedAt
}
```

```ts
const adapter = new PrismaAdapter({
  model: prisma.dbBucketImage,
  serializeJsonFields: true,
});
```

> **Note:** When `serializeJsonFields: true`, Prisma's `hasEvery` array operator is not available on string columns, so `query({ tags })` skips the database-level tag filter. If you need tag filtering on SQLite, prefer `SQLiteAdapter` (`json_each`) or filter in application code.
