# Security Guide

`db-bucket` enforces **7 layers of defense-in-depth** on the server. Never rely on client-side validation (`accept="image/*"`, `file.type`, or file extensions) alone.

---

## The 7 Security Shields

### 1. Magic-Byte Signature Validation (Anti-MIME Spoofing)
- Inspects raw binary header bytes (`JPEG`: `FF D8 FF`, `PNG`: `89 50 4E 47 0D 0A 1A 0A`, `GIF`: `GIF87a`/`GIF89a`, `WebP`: `RIFF????WEBP`).
- Ignores client-declared MIME types, Data URL prefixes, and file extensions.
- **Explicitly blocks SVGs (`<svg`), XML (`<?xml`), HTML (`<!doctype`/`<html`/`<script`), and PHP (`<?php`)** even if renamed to `.png` or wrapped in `data:image/png;base64,...`.

### 2. Pre-Decode Size, Dimension & Rate Limits (Anti-DoS)
- `maxFileSizeBytes` (default `512 KB`) is checked **before** decoding Base64 strings, calling `blob.arrayBuffer()`, or copying `TypedArray` buffers.
- Optional `maxWidth` / `maxHeight` reject decompression bombs or oversized image headers extracted directly from binary headers (zero extra dependencies).
- Pluggable `rateLimit(key, context)` hook runs **before** payload decoding on `upload()`.

### 3. Zero Base64 Storage
- Data URL prefixes are stripped immediately and strictly validated against base64 alphabet rules before decoding to raw `Uint8Array` / `Buffer`.
- Non-base64 data URLs (such as inline URL-encoded SVGs) are rejected immediately with `InvalidFileTypeError` (`415`).

### 4. Hardened HTTP Serving Headers
Every response from `bucket.serve()`, `createImageResponse()`, and `writeNodeImageResponse()` sets:

```http
Content-Type: <server-verified magic-byte MIME>
X-Content-Type-Options: nosniff
Content-Security-Policy: default-src 'none'; img-src 'self'; sandbox
Content-Disposition: inline; filename="<sanitized-filename>"
Cache-Control: public, max-age=31536000, immutable
ETag: "<sha256-hex>"
```

- `sanitizeFilename()` strips directory traversal (`../`, `..\\`), quotes, semicolons, CR/LF header injection (`\r\n`), and control characters.

### 5. Injection & Prototype Pollution Protection
- All IDs and pagination cursors must pass UUID or MongoDB ObjectId validation (`assertValidId`) **before** any adapter method is invoked.
- SQL adapters use strictly parameterized queries (`$1..$n` in Postgres, `?` in SQLite) and validate table names against `/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/`.
- `sanitizeMetadata()` recursively strips `__proto__`, `constructor`, `prototype`, `$`-prefixed MongoDB operator keys, and dot-notation keys (`a.b`), using `Object.defineProperty` so prototypes can never be mutated.
- `sanitizeTags()` strips leading `$`, control chars, and reserved keys.

### 6. Cryptographic Integrity & Deduplication
- Computes `SHA-256` over the raw binary buffer using Web Crypto (`crypto.subtle.digest`).
- Powers `ETag` / `304 Not Modified` caching, optional `deduplicate: true` (scoped to `(sha256, ownerId)`), and optional `verifyIntegrity: true` tamper detection on `get()` and `serve()`.

### 7. Authorization Hook (Anti-IDOR)
- Optional `authorize(record, context, action)` receives the fetched `ImageMetadata` (never loads binary blob unnecessarily!), your auth context, and `'get' | 'serve' | 'delete'`.
- Returns `false` → immediately throws `UnauthorizedError` (`403`).

---

## Critical Production Pitfall: Private Image Caching

The default `Cache-Control` header is:

```http
Cache-Control: public, max-age=31536000, immutable
```

That is ideal for **public** immutable images (avatars, blog headers, product photos).

**If an image is private (restricted by `authorize()`), override `cacheControl` to `private`:**

```ts
// Global default for an all-private bucket:
const privateBucket = new DbBucket({
  adapter,
  defaultCacheControl: 'private, max-age=3600', // or 'private, no-cache'
  authorize: (record, ctx) => Boolean(ctx && record.ownerId === ctx.userId),
});

// Or per request:
return await bucket.serve(id, {
  request: req,
  cacheControl: 'private, max-age=3600',
}, session);
```

This prevents CDNs and shared corporate proxies from caching User A's private image and serving it to User B.

---

## Distributed Rate Limiting (Production / Serverless)

`createMemoryRateLimiter()` is great for single-instance servers and local dev. For serverless (Vercel/Lambda) or multi-replica deployments, pass a Redis / Upstash hook:

```ts
import { Ratelimit } from '@upstash/ratelimit';
import { Redis } from '@upstash/redis';
import { DbBucket } from 'db-bucket/server';

const limiter = new Ratelimit({
  redis: Redis.fromEnv(),
  limiter: Ratelimit.slidingWindow(20, '1 m'),
});

export const bucket = new DbBucket({
  adapter,
  rateLimit: async (key) => {
    const res = await limiter.limit(`db-bucket:${key}`);
    return {
      allowed: res.success,
      retryAfterSeconds: res.success ? undefined : Math.ceil((res.reset - Date.now()) / 1000),
    };
  },
});
```

---

## Authorization Patterns (RBAC / Multi-Tenant)

```ts
interface RequestContext {
  userId: string;
  tenantId: string;
  role: 'member' | 'admin';
}

const bucket = new DbBucket<RequestContext>({
  adapter,
  authorize: (record, ctx, action) => {
    if (!ctx) return false;
    if (ctx.role === 'admin') return true;
    if (record.metadata.tenantId !== ctx.tenantId) return false;
    if (action === 'delete') return record.ownerId === ctx.userId;
    return true;
  },
});
```

## Security Checklist

- [ ] Always derive `ownerId` from your verified server session (never trust a client-sent `ownerId` form field).
- [ ] Always map `DbBucketError` to `err.statusCode` (`400/403/404/413/415/429`) and return `Retry-After` on `RateLimitExceededError`.
- [ ] Always set `cacheControl: 'private, ...'` for authenticated private images.
- [ ] Use a distributed `rateLimit` hook (Redis/Upstash) in multi-instance/serverless production.
- [ ] Enable `verifyIntegrity: true` for regulated or audit-sensitive image storage (receipts, KYC, documents).
