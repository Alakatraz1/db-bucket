import type {
  AllowedImageMimeType,
  DbBucketAdapter,
  ImageMetadata,
  ImageRecord,
  NormalizedQueryOptions,
  QueryResult,
} from '../shared/types.js';

/** Minimal structural interface matching a MongoDB `Collection` (no hard driver import). */
export interface MongoCollectionLike {
  insertOne(doc: Record<string, unknown>): Promise<unknown>;
  findOne(
    filter: Record<string, unknown>,
    options?: { projection?: Record<string, 0 | 1> },
  ): Promise<Record<string, unknown> | null>;
  find(
    filter: Record<string, unknown>,
    options?: { projection?: Record<string, 0 | 1> },
  ): {
    sort(sort: Record<string, 1 | -1>): {
      limit(n: number): {
        toArray(): Promise<Record<string, unknown>[]>;
      };
    };
  };
  deleteOne(filter: Record<string, unknown>): Promise<{ deletedCount?: number }>;
  createIndex?(spec: Record<string, 1 | -1>, options?: Record<string, unknown>): Promise<unknown>;
}

/** Optional BSON `Binary` constructor (`import { Binary } from 'mongodb'`). */
export type BsonBinaryConstructor = new (buffer: Uint8Array, subType?: number) => unknown;

export interface MongoDBAdapterOptions {
  /** MongoDB Collection instance (e.g. `db.collection('db_bucket_images')`). */
  collection: MongoCollectionLike;
  /** Optional `Binary` constructor from `mongodb` / `bson` to wrap raw bytes explicitly. */
  Binary?: BsonBinaryConstructor;
}

const METADATA_PROJECTION: Record<string, 0 | 1> = { data: 0 };

function toBsonBinary(bytes: Uint8Array, BinaryCtor?: BsonBinaryConstructor): unknown {
  const buf = typeof Buffer !== 'undefined' ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) : new Uint8Array(bytes);
  if (BinaryCtor) {
    return new BinaryCtor(buf, 0);
  }
  // Node.js Buffers are natively encoded as BSON BinData (subtype 0) by the official MongoDB driver.
  return buf;
}

function fromBsonBinary(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) {
    const out = new Uint8Array(value.byteLength);
    out.set(value);
    return out;
  }
  if (value && typeof value === 'object') {
    const obj = value as {
      value?: (asRaw?: boolean) => Uint8Array;
      buffer?: Uint8Array;
      position?: number;
    };
    if (typeof obj.value === 'function') {
      const raw = obj.value(true);
      if (raw instanceof Uint8Array) {
        const out = new Uint8Array(raw.byteLength);
        out.set(raw);
        return out;
      }
    }
    if (obj.buffer instanceof Uint8Array) {
      const len = typeof obj.position === 'number' ? obj.position : obj.buffer.byteLength;
      const slice = obj.buffer.subarray(0, len);
      const out = new Uint8Array(slice.byteLength);
      out.set(slice);
      return out;
    }
  }
  throw new TypeError('Stored MongoDB document `data` field is not a valid binary blob.');
}

function docToMetadata(doc: Record<string, unknown>): ImageMetadata {
  return {
    id: String(doc._id),
    mimeType: doc.mimeType as AllowedImageMimeType,
    sizeBytes: Number(doc.sizeBytes),
    sha256: String(doc.sha256),
    originalName: String(doc.originalName),
    ...(typeof doc.width === 'number' ? { width: doc.width } : {}),
    ...(typeof doc.height === 'number' ? { height: doc.height } : {}),
    ...(typeof doc.ownerId === 'string' ? { ownerId: doc.ownerId } : {}),
    tags: Array.isArray(doc.tags) ? doc.tags.map(String) : [],
    metadata:
      doc.metadata && typeof doc.metadata === 'object' && !Array.isArray(doc.metadata)
        ? (doc.metadata as Record<string, unknown>)
        : {},
    createdAt: doc.createdAt instanceof Date ? doc.createdAt : new Date(String(doc.createdAt)),
    updatedAt: doc.updatedAt instanceof Date ? doc.updatedAt : new Date(String(doc.updatedAt)),
  };
}

/**
 * MongoDB adapter storing images as native BSON `Binary` (`BinData`), never Base64.
 * Metadata queries strictly apply `{ projection: { data: 0 } }` so blobs are never loaded into RAM.
 */
export class MongoDBAdapter implements DbBucketAdapter {
  private readonly collection: MongoCollectionLike;
  private readonly BinaryCtor?: BsonBinaryConstructor;

  constructor(options: MongoDBAdapterOptions) {
    this.collection = options.collection;
    this.BinaryCtor = options.Binary;
  }

  /** Creates recommended indexes for fast metadata filtering, dedup, and pagination. */
  async ensureIndexes(): Promise<void> {
    if (!this.collection.createIndex) return;
    await Promise.all([
      this.collection.createIndex({ sha256: 1, ownerId: 1 }),
      this.collection.createIndex({ ownerId: 1, createdAt: -1 }),
      this.collection.createIndex({ tags: 1 }),
      this.collection.createIndex({ mimeType: 1 }),
      this.collection.createIndex({ createdAt: -1 }),
    ]);
  }

  async insert(record: ImageRecord): Promise<ImageMetadata> {
    const doc: Record<string, unknown> = {
      _id: record.id,
      mimeType: record.mimeType,
      sizeBytes: record.sizeBytes,
      sha256: record.sha256,
      originalName: record.originalName,
      ...(record.width !== undefined ? { width: record.width } : {}),
      ...(record.height !== undefined ? { height: record.height } : {}),
      ...(record.ownerId !== undefined ? { ownerId: record.ownerId } : {}),
      tags: [...record.tags],
      metadata: record.metadata,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      data: toBsonBinary(record.data, this.BinaryCtor),
    };
    await this.collection.insertOne(doc);
    return docToMetadata(doc);
  }

  async findById(id: string): Promise<ImageRecord | null> {
    const doc = await this.collection.findOne({ _id: id });
    if (!doc) return null;
    return {
      ...docToMetadata(doc),
      data: fromBsonBinary(doc.data),
    };
  }

  async findMetadataById(id: string): Promise<ImageMetadata | null> {
    const doc = await this.collection.findOne({ _id: id }, { projection: METADATA_PROJECTION });
    if (!doc) return null;
    return docToMetadata(doc);
  }

  async findByHash(sha256: string, ownerId?: string): Promise<ImageMetadata | null> {
    const filter: Record<string, unknown> = { sha256 };
    if (ownerId !== undefined) {
      filter.ownerId = ownerId;
    }
    const doc = await this.collection.findOne(filter, { projection: METADATA_PROJECTION });
    if (!doc) return null;
    return docToMetadata(doc);
  }

  async query(options: NormalizedQueryOptions): Promise<QueryResult> {
    const filter: Record<string, unknown> = {};
    if (options.ownerId !== undefined) {
      filter.ownerId = options.ownerId;
    }
    if (options.mimeType !== undefined) {
      filter.mimeType = options.mimeType;
    }
    if (options.tags && options.tags.length > 0) {
      filter.tags = { $all: options.tags };
    }
    if (options.cursor !== undefined) {
      filter._id = { $lt: options.cursor };
    }

    const docs = await this.collection
      .find(filter, { projection: METADATA_PROJECTION })
      .sort({ _id: -1 })
      .limit(options.limit + 1)
      .toArray();

    const hasMore = docs.length > options.limit;
    const page = hasMore ? docs.slice(0, options.limit) : docs;
    const items = page.map(docToMetadata);
    const nextCursor = hasMore ? items[items.length - 1]!.id : null;

    return { items, nextCursor };
  }

  async delete(id: string): Promise<boolean> {
    const res = await this.collection.deleteOne({ _id: id });
    return (res.deletedCount ?? 0) > 0;
  }
}
