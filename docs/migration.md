# Cursor Pagination & S3 / Cloudflare R2 Migration

`db-bucket` is designed to keep you fast from day one **and** give you a painless exit hatch when your app scales past database blob storage.

---

## When to Stay on `db-bucket` vs. Migrate

| Signal | Stay on `db-bucket` | Migrate to S3 / Cloudflare R2 |
| --- | --- | --- |
| Total compressed image size | `< 1–5 GB` | `> 20–30%` of your total DB size |
| Average file size | `< 512 KB` (avatars, receipts, thumbnails) | `> 2 MB` (RAW photos, high-res galleries, video) |
| Delivery pattern | App server + browser/CDN ETag caching | Massive global direct-to-CDN traffic |
| Backups | Fast, single atomic DB backup | Image blobs slowing down DB snapshots |

---

## Cursor Pagination Cookbook

`bucket.query()` **never loads binary blobs**. Always iterate using `nextCursor`:

```ts
let cursor: string | undefined;
const allMeta = [];

do {
  const page = await bucket.query({
    ownerId: 'user-123',
    tags: ['product'],
    mimeType: 'image/webp',
    limit: 50, // default: 20, max: 100
    cursor,
  });

  allMeta.push(...page.items);
  cursor = page.nextCursor ?? undefined;
} while (cursor);
```

---

## Exporting to S3 or Cloudflare R2

Use `bucket.exportAll()` (an `AsyncGenerator<ImageRecord>`) or `bucket.migrateTo()` to stream images in bounded batches without blowing up RAM.

### Example: Migrate to Cloudflare R2 / AWS S3 (`@aws-sdk/client-s3`)

```ts
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { extensionForMimeType } from 'db-bucket';
import { bucket } from './lib/bucket';

const s3 = new S3Client({
  region: 'auto', // or your AWS region
  endpoint: process.env.R2_ENDPOINT,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID!,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
  },
});

// 1. Dry-run first to inspect count and total bytes
const dry = await bucket.migrateTo(async () => {}, {
  batchSize: 50,
  dryRun: true,
});
console.log(`Ready to migrate ${dry.processed} images (${(dry.totalBytes / 1e6).toFixed(2)} MB)`);

// 2. Real migration
const result = await bucket.migrateTo(
  async (image) => {
    const ext = extensionForMimeType(image.mimeType);
    const key = `images/${image.id}.${ext}`;

    await s3.send(
      new PutObjectCommand({
        Bucket: process.env.R2_BUCKET!,
        Key: key,
        Body: image.data, // raw Uint8Array — zero Base64 conversion
        ContentType: image.mimeType,
        CacheControl: 'public, max-age=31536000, immutable',
        Metadata: {
          sha256: image.sha256,
          originalName: image.originalName,
        },
      }),
    );
  },
  {
    batchSize: 50,
    onProgress: ({ processed, totalBytes, lastId }) => {
      console.log(`[${processed}] ${(totalBytes / 1e6).toFixed(2)} MB (last: ${lastId})`);
    },
  },
);

console.log('Migration complete:', result);
```

### Example: Filtered Export with `for await`

```ts
for await (const record of bucket.exportAll({
  batchSize: 25,
  ownerId: 'tenant-acme',
  tags: ['invoice'],
})) {
  await uploadToArchive(record.id, record.data, record.mimeType);
}
```

---

## Zero-Downtime Dual-Read Migration Strategy

1. **Dual-write new uploads** directly to S3/R2 while storing the object key in your DB metadata table.
2. **Run `bucket.migrateTo()`** in the background to backfill existing DB blobs into S3/R2 (keep `images/{id}.{ext}` deterministic).
3. **Update your serve route** to redirect/stream from S3/R2 if present, falling back to `bucket.serve(id)` if not yet migrated.
4. **Verify checksums** (compare S3 ETag/metadata `sha256` against DB `sha256`).
5. **Drop or archive** the binary column/collection after 100% verification.
