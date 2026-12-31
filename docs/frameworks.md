# Framework Integration Guides

Copy-pasteable, production-ready recipes for every major TypeScript web framework.

---

## Next.js (App Router)

### 1. Shared Bucket (`lib/bucket.ts`)

```ts
import { Pool } from 'pg';
import { DbBucket, createMemoryRateLimiter } from 'db-bucket/server';
import { PostgresAdapter } from 'db-bucket/adapters/postgres';

export interface AuthContext {
  userId: string;
  role: 'user' | 'admin';
}

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

export const bucket = new DbBucket<AuthContext>({
  adapter: new PostgresAdapter({ client: pool }),
  maxFileSizeBytes: 512 * 1024, // 512 KB
  deduplicate: true,
  verifyIntegrity: true,
  rateLimit: createMemoryRateLimiter({ maxUploadsPerKey: 20, windowMs: 60_000 }),
  authorize: (record, ctx, action) => {
    if (action === 'serve') {
      // Allow public images; restrict private ones to owner/admin
      if (!record.metadata.private) return true;
      return Boolean(ctx && (ctx.role === 'admin' || ctx.userId === record.ownerId));
    }
    return Boolean(ctx && (ctx.role === 'admin' || ctx.userId === record.ownerId));
  },
});
```

### 2. Upload & List Route (`app/api/images/route.ts`)

```ts
import { NextRequest, NextResponse } from 'next/server';
import { DbBucketError } from 'db-bucket';
import { bucket } from '@/lib/bucket';

function safeParseJson<T>(raw: FormDataEntryValue | null, fallback: T): T {
  if (typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function POST(req: NextRequest) {
  try {
    // Replace with your real session lookup (NextAuth / Clerk / Lucia / JWT)
    const userId = 'user-123';
    const form = await req.formData();
    const file = form.get('file');
    if (!(file instanceof File)) {
      return NextResponse.json({ error: 'Missing file field' }, { status: 400 });
    }

    const tags = safeParseJson<string[]>(form.get('tags'), []);
    const metadata = safeParseJson<Record<string, unknown>>(form.get('metadata'), {});

    const meta = await bucket.upload(file, {
      originalName: file.name,
      ownerId: userId,
      tags,
      metadata,
    });

    return NextResponse.json(meta, { status: 201 });
  } catch (err) {
    if (err instanceof DbBucketError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode },
      );
    }
    throw err;
  }
}

export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    const tags = sp.getAll('tag');
    const limit = sp.get('limit') ? Number(sp.get('limit')) : 20;
    const cursor = sp.get('cursor') ?? undefined;

    const result = await bucket.query({
      ownerId: 'user-123',
      tags: tags.length ? tags : undefined,
      limit,
      cursor,
    });
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof DbBucketError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.statusCode });
    }
    throw err;
  }
}
```

### 3. Serve & Delete Route (`app/api/images/[id]/route.ts`)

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
    const session = { userId: 'user-123', role: 'user' as const };
    // For private images, pass cacheControl: 'private, max-age=3600'
    return await bucket.serve(id, { request: req }, session);
  } catch (err) {
    if (err instanceof DbBucketError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.statusCode });
    }
    throw err;
  }
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const session = { userId: 'user-123', role: 'user' as const };
    await bucket.delete(id, session);
    return new NextResponse(null, { status: 204 });
  } catch (err) {
    if (err instanceof DbBucketError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.statusCode });
    }
    throw err;
  }
}
```

### 4. Client Upload Component (`components/ImageUploader.tsx`)

```tsx
'use client';

import { useState } from 'react';
import { prepareBlobUpload, uploadPreparedImage } from 'db-bucket/client';

export function ImageUploader({ onUploaded }: { onUploaded: (id: string) => void }) {
  const [busy, setBusy] = useState(false);

  async function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    try {
      // Compresses to max 800px WebP (JPEG fallback) and strips EXIF/GPS metadata.
      const prepared = await prepareBlobUpload(file, {
        maxDimension: 800,
        quality: 0.75,
      });
      const res = await uploadPreparedImage('/api/images', prepared, {
        tags: ['avatar'],
        metadata: { alt: file.name },
      });
      if (!res.ok) throw new Error((await res.json()).error);
      const meta = (await res.json()) as { id: string };
      onUploaded(meta.id);
    } finally {
      setBusy(false);
    }
  }

  return <input type="file" accept="image/jpeg,image/png,image/webp,image/gif" disabled={busy} onChange={handleChange} />;
}
```

---

## Express

Uses `express.raw()` for direct binary uploads (or `multer.memoryStorage()` for multipart) and `writeNodeImageResponse()` for hardened serving with `304 Not Modified`.

```ts
import express, { type Request, type Response, type NextFunction } from 'express';
import { DbBucketError } from 'db-bucket';
import { DbBucket, InMemoryAdapter, writeNodeImageResponse } from 'db-bucket/server';

const bucket = new DbBucket({ adapter: new InMemoryAdapter() });
const app = express();

// Direct binary upload (pair with uploadPreparedImage(url, prepared, { mode: 'binary' }))
app.post(
  '/api/images',
  express.raw({ type: ['image/*', 'application/octet-stream'], limit: '1mb' }),
  async (req, res, next) => {
    try {
      const meta = await bucket.upload(req.body, {
        originalName: req.header('x-original-name'),
        ownerId: req.header('x-owner-id'),
      });
      res.status(201).json(meta);
    } catch (err) {
      next(err);
    }
  },
);

app.get('/api/images', async (req, res, next) => {
  try {
    const page = await bucket.query({
      ownerId: typeof req.query.ownerId === 'string' ? req.query.ownerId : undefined,
      cursor: typeof req.query.cursor === 'string' ? req.query.cursor : undefined,
      limit: req.query.limit ? Number(req.query.limit) : 20,
    });
    res.json(page);
  } catch (err) {
    next(err);
  }
});

app.get('/api/images/:id', async (req, res, next) => {
  try {
    const record = await bucket.get(req.params.id);
    writeNodeImageResponse(res, record, req.headers);
  } catch (err) {
    next(err);
  }
});

app.delete('/api/images/:id', async (req, res, next) => {
  try {
    await bucket.delete(req.params.id);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

// Centralized error handler mapping DbBucketError -> HTTP status
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof DbBucketError) {
    res.status(err.statusCode).json({ error: err.message, code: err.code });
    return;
  }
  res.status(500).json({ error: 'Internal server error' });
});
```

> Tip: For zero-blob `304 Not Modified` in Express too, call `const webRes = await bucket.serve(req.params.id, { headers: req.headers });`, copy `webRes.headers`, set `res.status(webRes.status)`, and send `Buffer.from(await webRes.arrayBuffer())` (empty on 304).

---

## SvelteKit

```ts
// src/routes/api/images/+server.ts
import { json } from '@sveltejs/kit';
import { DbBucketError } from 'db-bucket';
import { bucket } from '$lib/server/bucket';

export async function POST({ request }) {
  try {
    const form = await request.formData();
    const file = form.get('file');
    if (!(file instanceof File)) return json({ error: 'Missing file' }, { status: 400 });
    const meta = await bucket.upload(file, { originalName: file.name });
    return json(meta, { status: 201 });
  } catch (err) {
    if (err instanceof DbBucketError) return json({ error: err.message, code: err.code }, { status: err.statusCode });
    throw err;
  }
}

// src/routes/api/images/[id]/+server.ts
export async function GET({ params, request }) {
  try {
    return await bucket.serve(params.id, { request });
  } catch (err) {
    if (err instanceof DbBucketError) return json({ error: err.message, code: err.code }, { status: err.statusCode });
    throw err;
  }
}
```

---

## Remix / React Router v7

```ts
// app/routes/api.images.$id.ts
import { DbBucketError } from 'db-bucket';
import { bucket } from '~/lib/bucket.server';

export async function loader({ params, request }: { params: { id?: string }; request: Request }) {
  try {
    return await bucket.serve(params.id ?? '', { request });
  } catch (err) {
    if (err instanceof DbBucketError) {
      return Response.json({ error: err.message, code: err.code }, { status: err.statusCode });
    }
    throw err;
  }
}
```

---

## Nuxt / Nitro

```ts
// server/api/images/[id].get.ts
import { DbBucketError } from 'db-bucket';
import { bucket } from '~/server/utils/bucket';

export default defineEventHandler(async (event) => {
  try {
    const id = getRouterParam(event, 'id') ?? '';
    return await bucket.serve(id, { headers: getRequestHeaders(event) });
  } catch (err) {
    if (err instanceof DbBucketError) {
      setResponseStatus(event, err.statusCode);
      return { error: err.message, code: err.code };
    }
    throw err;
  }
});
```

---

## Hono

```ts
import { Hono } from 'hono';
import { DbBucketError } from 'db-bucket';
import { bucket } from './bucket';

const app = new Hono();

app.post('/api/images', async (c) => {
  const form = await c.req.formData();
  const file = form.get('file');
  if (!(file instanceof File)) return c.json({ error: 'Missing file' }, 400);
  const meta = await bucket.upload(file, { originalName: file.name });
  return c.json(meta, 201);
});

app.get('/api/images/:id', (c) => bucket.serve(c.req.param('id'), { request: c.req.raw }));

app.onError((err, c) => {
  if (err instanceof DbBucketError) {
    return c.json({ error: err.message, code: err.code }, err.statusCode as 400);
  }
  return c.json({ error: 'Internal server error' }, 500);
});
```
