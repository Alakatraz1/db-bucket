import type {
  AllowedImageMimeType,
  DbBucketAdapter,
  ImageMetadata,
  ImageRecord,
  NormalizedQueryOptions,
  QueryResult,
} from '../shared/types.js';

/** Minimal structural interface matching a Prisma model delegate (e.g. `prisma.dbBucketImage`). */
export interface PrismaImageDelegateLike {
  create(args: {
    data: Record<string, unknown>;
    select?: Record<string, boolean>;
  }): Promise<Record<string, unknown>>;
  findUnique(args: {
    where: Record<string, unknown>;
    select?: Record<string, boolean>;
  }): Promise<Record<string, unknown> | null>;
  findFirst(args: {
    where: Record<string, unknown>;
    select?: Record<string, boolean>;
  }): Promise<Record<string, unknown> | null>;
  findMany(args: {
    where?: Record<string, unknown>;
    orderBy?: Record<string, 'asc' | 'desc'>;
    take?: number;
    select?: Record<string, boolean>;
  }): Promise<Record<string, unknown>[]>;
  deleteMany(args: { where: Record<string, unknown> }): Promise<{ count: number }>;
}

export interface PrismaAdapterOptions {
  /** Prisma model delegate, e.g. `prisma.dbBucketImage`. */
  model: PrismaImageDelegateLike;
  /** Set to `true` for SQLite Prisma schemas that store `tags` and `metadata` as JSON strings. */
  serializeJsonFields?: boolean;
}

/** Reference Prisma schema snippet compatible with PostgreSQL, MySQL, and MongoDB. */
export const PRISMA_SCHEMA_SNIPPET = `model DbBucketImage {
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
}`;

const METADATA_SELECT: Record<string, boolean> = {
  id: true,
  mimeType: true,
  sizeBytes: true,
  sha256: true,
  originalName: true,
  width: true,
  height: true,
  ownerId: true,
  tags: true,
  metadata: true,
  createdAt: true,
  updatedAt: true,
};

const FULL_SELECT: Record<string, boolean> = {
  ...METADATA_SELECT,
  data: true,
};

function toBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) {
    const out = new Uint8Array(value.byteLength);
    out.set(value);
    return out;
  }
  throw new TypeError('Stored Prisma `data` field is not a valid Bytes buffer.');
}

function rowToMetadata(row: Record<string, unknown>): ImageMetadata {
  let tags: string[] = [];
  if (Array.isArray(row.tags)) {
    tags = row.tags.map(String);
  } else if (typeof row.tags === 'string') {
    try {
      const parsed = JSON.parse(row.tags);
      if (Array.isArray(parsed)) tags = parsed.map(String);
    } catch {
      tags = [];
    }
  }

  let metadata: Record<string, unknown> = {};
  if (row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)) {
    metadata = row.metadata as Record<string, unknown>;
  } else if (typeof row.metadata === 'string') {
    try {
      const parsed = JSON.parse(row.metadata);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        metadata = parsed as Record<string, unknown>;
      }
    } catch {
      metadata = {};
    }
  }

  return {
    id: String(row.id),
    mimeType: row.mimeType as AllowedImageMimeType,
    sizeBytes: Number(row.sizeBytes),
    sha256: String(row.sha256),
    originalName: String(row.originalName),
    ...(typeof row.width === 'number' ? { width: row.width } : {}),
    ...(typeof row.height === 'number' ? { height: row.height } : {}),
    ...(typeof row.ownerId === 'string' ? { ownerId: row.ownerId } : {}),
    tags,
    metadata,
    createdAt: row.createdAt instanceof Date ? row.createdAt : new Date(String(row.createdAt)),
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt : new Date(String(row.updatedAt)),
  };
}

/**
 * Generic Prisma adapter storing binary images in a `Bytes` column.
 * Strictly passes an explicit `select` excluding `data` on all metadata/query operations.
 */
export class PrismaAdapter implements DbBucketAdapter {
  private readonly model: PrismaImageDelegateLike;
  private readonly serializeJsonFields: boolean;

  constructor(options: PrismaAdapterOptions) {
    this.model = options.model;
    this.serializeJsonFields = options.serializeJsonFields ?? false;
  }

  async insert(record: ImageRecord): Promise<ImageMetadata> {
    const binaryData =
      typeof Buffer !== 'undefined'
        ? Buffer.from(record.data.buffer, record.data.byteOffset, record.data.byteLength)
        : new Uint8Array(record.data);

    const row = await this.model.create({
      data: {
        id: record.id,
        mimeType: record.mimeType,
        sizeBytes: record.sizeBytes,
        sha256: record.sha256,
        originalName: record.originalName,
        width: record.width ?? null,
        height: record.height ?? null,
        ownerId: record.ownerId ?? null,
        tags: this.serializeJsonFields ? JSON.stringify(record.tags) : [...record.tags],
        metadata: this.serializeJsonFields ? JSON.stringify(record.metadata) : record.metadata,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        data: binaryData,
      },
      select: METADATA_SELECT,
    });

    return rowToMetadata(row);
  }

  async findById(id: string): Promise<ImageRecord | null> {
    const row = await this.model.findUnique({
      where: { id },
      select: FULL_SELECT,
    });
    if (!row) return null;
    return {
      ...rowToMetadata(row),
      data: toBytes(row.data),
    };
  }

  async findMetadataById(id: string): Promise<ImageMetadata | null> {
    const row = await this.model.findUnique({
      where: { id },
      select: METADATA_SELECT,
    });
    if (!row) return null;
    return rowToMetadata(row);
  }

  async findByHash(sha256: string, ownerId?: string): Promise<ImageMetadata | null> {
    const where: Record<string, unknown> = { sha256 };
    if (ownerId !== undefined) {
      where.ownerId = ownerId;
    }
    const row = await this.model.findFirst({
      where,
      select: METADATA_SELECT,
    });
    if (!row) return null;
    return rowToMetadata(row);
  }

  async query(options: NormalizedQueryOptions): Promise<QueryResult> {
    const where: Record<string, unknown> = {};
    if (options.ownerId !== undefined) {
      where.ownerId = options.ownerId;
    }
    if (options.mimeType !== undefined) {
      where.mimeType = options.mimeType;
    }
    if (options.tags && options.tags.length > 0 && !this.serializeJsonFields) {
      where.tags = { hasEvery: options.tags };
    }
    if (options.cursor !== undefined) {
      where.id = { lt: options.cursor };
    }

    const rows = await this.model.findMany({
      where,
      orderBy: { id: 'desc' },
      take: options.limit + 1,
      select: METADATA_SELECT,
    });

    const hasMore = rows.length > options.limit;
    const page = hasMore ? rows.slice(0, options.limit) : rows;
    const items = page.map(rowToMetadata);
    const nextCursor = hasMore ? items[items.length - 1]!.id : null;

    return { items, nextCursor };
  }

  async delete(id: string): Promise<boolean> {
    const res = await this.model.deleteMany({ where: { id } });
    return res.count > 0;
  }
}
