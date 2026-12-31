import type {
  DbBucketAdapter,
  ImageMetadata,
  ImageRecord,
  NormalizedQueryOptions,
  QueryResult,
} from '../shared/types.js';

function cloneMetadata(record: ImageMetadata): ImageMetadata {
  return {
    id: record.id,
    mimeType: record.mimeType,
    sizeBytes: record.sizeBytes,
    sha256: record.sha256,
    originalName: record.originalName,
    ...(record.width !== undefined ? { width: record.width } : {}),
    ...(record.height !== undefined ? { height: record.height } : {}),
    ...(record.ownerId !== undefined ? { ownerId: record.ownerId } : {}),
    tags: [...record.tags],
    metadata: structuredClone(record.metadata),
    createdAt: new Date(record.createdAt.getTime()),
    updatedAt: new Date(record.updatedAt.getTime()),
  };
}

/**
 * Lightweight in-memory adapter for local development, prototyping, and testing.
 * Strictly strips `data` on metadata lookups and `query()` calls to mirror DB projections.
 */
export class InMemoryAdapter implements DbBucketAdapter {
  private readonly store = new Map<string, ImageRecord>();

  async insert(record: ImageRecord): Promise<ImageMetadata> {
    const copy = new Uint8Array(record.data.byteLength);
    copy.set(record.data);
    this.store.set(record.id, {
      ...cloneMetadata(record),
      data: copy,
    });
    return cloneMetadata(record);
  }

  async findById(id: string): Promise<ImageRecord | null> {
    const record = this.store.get(id);
    if (!record) return null;
    const dataCopy = new Uint8Array(record.data.byteLength);
    dataCopy.set(record.data);
    return {
      ...cloneMetadata(record),
      data: dataCopy,
    };
  }

  async findMetadataById(id: string): Promise<ImageMetadata | null> {
    const record = this.store.get(id);
    if (!record) return null;
    return cloneMetadata(record);
  }

  async findByHash(sha256: string, ownerId?: string): Promise<ImageMetadata | null> {
    for (const record of this.store.values()) {
      if (record.sha256 === sha256 && (ownerId === undefined || record.ownerId === ownerId)) {
        return cloneMetadata(record);
      }
    }
    return null;
  }

  async query(options: NormalizedQueryOptions): Promise<QueryResult> {
    const filtered: ImageRecord[] = [];
    for (const record of this.store.values()) {
      if (options.ownerId !== undefined && record.ownerId !== options.ownerId) continue;
      if (options.mimeType !== undefined && record.mimeType !== options.mimeType) continue;
      if (
        options.tags &&
        options.tags.length > 0 &&
        !options.tags.every((t) => record.tags.includes(t))
      ) {
        continue;
      }
      filtered.push(record);
    }

    // Deterministic descending order by createdAt then id.
    filtered.sort((a, b) => {
      const diff = b.createdAt.getTime() - a.createdAt.getTime();
      if (diff !== 0) return diff;
      return b.id.localeCompare(a.id);
    });

    let startIdx = 0;
    if (options.cursor !== undefined) {
      const cursorIdx = filtered.findIndex((r) => r.id === options.cursor);
      startIdx = cursorIdx >= 0 ? cursorIdx + 1 : filtered.length;
    }

    const slice = filtered.slice(startIdx, startIdx + options.limit + 1);
    const hasMore = slice.length > options.limit;
    const page = hasMore ? slice.slice(0, options.limit) : slice;
    const nextCursor = hasMore ? page[page.length - 1]!.id : null;

    return {
      items: page.map(cloneMetadata),
      nextCursor,
    };
  }

  async delete(id: string): Promise<boolean> {
    return this.store.delete(id);
  }
}
