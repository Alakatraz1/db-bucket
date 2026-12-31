import type {
  DbBucketAdapter,
  ExportAllOptions,
  ImageRecord,
  MigrateBucketOptions,
} from '../shared/types.js';

/**
 * Memory-safe async iterator yielding full `ImageRecord` items across cursor-paginated batches.
 * Designed for seamless migration to S3 / Cloudflare R2 / GCS when outgrowing database storage.
 */
export async function* exportAllImages(
  adapter: DbBucketAdapter,
  options?: ExportAllOptions,
): AsyncGenerator<ImageRecord, void, unknown> {
  const batchSize = Math.min(Math.max(options?.batchSize ?? 50, 1), 100);
  let cursor: string | undefined;

  while (true) {
    const page = await adapter.query({
      limit: batchSize,
      ...(cursor !== undefined ? { cursor } : {}),
      ...(options?.ownerId !== undefined ? { ownerId: options.ownerId } : {}),
      ...(options?.tags !== undefined ? { tags: options.tags } : {}),
      ...(options?.mimeType !== undefined ? { mimeType: options.mimeType } : {}),
    });

    if (page.items.length === 0) break;

    for (const meta of page.items) {
      const record = await adapter.findById(meta.id);
      if (record) {
        yield record;
      }
    }

    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }
}

/**
 * Streams every stored image to a user-provided writer (e.g. S3 `PutObjectCommand`).
 */
export async function migrateBucket(
  source: DbBucketAdapter,
  writer: (record: ImageRecord) => Promise<void>,
  options?: MigrateBucketOptions,
): Promise<{ processed: number; totalBytes: number }> {
  let processed = 0;
  let totalBytes = 0;

  for await (const record of exportAllImages(source, options)) {
    if (!options?.dryRun) {
      await writer(record);
    }
    processed++;
    totalBytes += record.sizeBytes;
    options?.onProgress?.({
      processed,
      totalBytes,
      lastId: record.id,
    });
  }

  return { processed, totalBytes };
}
