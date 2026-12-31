import { ValidationError } from '../shared/errors.js';
import type {
  AllowedImageMimeType,
  DbBucketAdapter,
  ImageMetadata,
  ImageRecord,
  NormalizedQueryOptions,
  QueryResult,
} from '../shared/types.js';

/** Minimal structural interface matching a `pg.Pool` or `pg.Client`. */
export interface PostgresClientLike {
  query(text: string, values?: unknown[]): Promise<{
    rows: Record<string, unknown>[];
    rowCount?: number | null;
  }>;
}

export interface PostgresAdapterOptions {
  /** A `pg.Pool` or `pg.Client` instance. */
  client: PostgresClientLike;
  /** Table name (strictly validated identifier, default: `db_bucket_images`). */
  tableName?: string;
}

const SAFE_TABLE_NAME_REGEX = /^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/;
const METADATA_COLUMNS =
  'id, mime_type, size_bytes, sha256, original_name, width, height, owner_id, tags, metadata, created_at, updated_at';

function assertSafeTableName(name: string): string {
  if (!SAFE_TABLE_NAME_REGEX.test(name)) {
    throw new ValidationError(
      `Invalid SQL table name "${name}". Must match ${SAFE_TABLE_NAME_REGEX.source}.`,
    );
  }
  return name;
}

export function getPostgresSchemaSql(tableName = 'db_bucket_images'): string {
  const table = assertSafeTableName(tableName);
  return `CREATE TABLE IF NOT EXISTS ${table} (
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
CREATE INDEX IF NOT EXISTS idx_${table}_sha256 ON ${table} (sha256, owner_id);
CREATE INDEX IF NOT EXISTS idx_${table}_owner_created ON ${table} (owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_${table}_tags ON ${table} USING GIN (tags);
CREATE INDEX IF NOT EXISTS idx_${table}_mime ON ${table} (mime_type);`;
}

export const POSTGRES_SCHEMA_SQL = getPostgresSchemaSql('db_bucket_images');

function toBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) {
    const out = new Uint8Array(value.byteLength);
    out.set(value);
    return out;
  }
  throw new TypeError('Stored PostgreSQL `data` column is not a valid BYTEA buffer.');
}

function rowToMetadata(row: Record<string, unknown>): ImageMetadata {
  return {
    id: String(row.id),
    mimeType: row.mime_type as AllowedImageMimeType,
    sizeBytes: Number(row.size_bytes),
    sha256: String(row.sha256),
    originalName: String(row.original_name),
    ...(typeof row.width === 'number' ? { width: row.width } : {}),
    ...(typeof row.height === 'number' ? { height: row.height } : {}),
    ...(typeof row.owner_id === 'string' ? { ownerId: row.owner_id } : {}),
    tags: Array.isArray(row.tags) ? row.tags.map(String) : [],
    metadata:
      row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
        ? (row.metadata as Record<string, unknown>)
        : {},
    createdAt: row.created_at instanceof Date ? row.created_at : new Date(String(row.created_at)),
    updatedAt: row.updated_at instanceof Date ? row.updated_at : new Date(String(row.updated_at)),
  };
}

/**
 * PostgreSQL adapter using strictly parameterized `$1..$n` queries and native `BYTEA` storage.
 * Metadata and query methods explicitly exclude the `data` column.
 */
export class PostgresAdapter implements DbBucketAdapter {
  private readonly client: PostgresClientLike;
  private readonly table: string;

  constructor(options: PostgresAdapterOptions) {
    this.client = options.client;
    this.table = assertSafeTableName(options.tableName ?? 'db_bucket_images');
  }

  /** Creates the table and recommended indexes if they do not exist. */
  async ensureSchema(): Promise<void> {
    await this.client.query(getPostgresSchemaSql(this.table));
  }

  async insert(record: ImageRecord): Promise<ImageMetadata> {
    const binaryParam =
      typeof Buffer !== 'undefined'
        ? Buffer.from(record.data.buffer, record.data.byteOffset, record.data.byteLength)
        : new Uint8Array(record.data);

    const sql = `INSERT INTO ${this.table}
      (id, mime_type, size_bytes, sha256, original_name, width, height, owner_id, tags, metadata, created_at, updated_at, data)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13)
      RETURNING ${METADATA_COLUMNS}`;

    const values = [
      record.id,
      record.mimeType,
      record.sizeBytes,
      record.sha256,
      record.originalName,
      record.width ?? null,
      record.height ?? null,
      record.ownerId ?? null,
      record.tags,
      JSON.stringify(record.metadata),
      record.createdAt,
      record.updatedAt,
      binaryParam,
    ];

    const res = await this.client.query(sql, values);
    const row = res.rows[0];
    if (row) return rowToMetadata(row);

    const { data: _omit, ...meta } = record;
    return meta;
  }

  async findById(id: string): Promise<ImageRecord | null> {
    const sql = `SELECT ${METADATA_COLUMNS}, data FROM ${this.table} WHERE id = $1 LIMIT 1`;
    const res = await this.client.query(sql, [id]);
    const row = res.rows[0];
    if (!row) return null;
    return {
      ...rowToMetadata(row),
      data: toBytes(row.data),
    };
  }

  async findMetadataById(id: string): Promise<ImageMetadata | null> {
    const sql = `SELECT ${METADATA_COLUMNS} FROM ${this.table} WHERE id = $1 LIMIT 1`;
    const res = await this.client.query(sql, [id]);
    const row = res.rows[0];
    if (!row) return null;
    return rowToMetadata(row);
  }

  async findByHash(sha256: string, ownerId?: string): Promise<ImageMetadata | null> {
    const params: unknown[] = [sha256];
    let sql = `SELECT ${METADATA_COLUMNS} FROM ${this.table} WHERE sha256 = $1`;
    if (ownerId !== undefined) {
      params.push(ownerId);
      sql += ` AND owner_id = $2`;
    }
    sql += ` LIMIT 1`;
    const res = await this.client.query(sql, params);
    const row = res.rows[0];
    if (!row) return null;
    return rowToMetadata(row);
  }

  async query(options: NormalizedQueryOptions): Promise<QueryResult> {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (options.ownerId !== undefined) {
      params.push(options.ownerId);
      conditions.push(`owner_id = $${params.length}`);
    }
    if (options.mimeType !== undefined) {
      params.push(options.mimeType);
      conditions.push(`mime_type = $${params.length}`);
    }
    if (options.tags && options.tags.length > 0) {
      params.push(options.tags);
      conditions.push(`tags @> $${params.length}::text[]`);
    }
    if (options.cursor !== undefined) {
      params.push(options.cursor);
      conditions.push(`id < $${params.length}`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    params.push(options.limit + 1);
    const limitParam = `$${params.length}`;

    const sql = `SELECT ${METADATA_COLUMNS} FROM ${this.table} ${whereClause} ORDER BY id DESC LIMIT ${limitParam}`;
    const res = await this.client.query(sql, params);

    const hasMore = res.rows.length > options.limit;
    const page = hasMore ? res.rows.slice(0, options.limit) : res.rows;
    const items = page.map(rowToMetadata);
    const nextCursor = hasMore ? items[items.length - 1]!.id : null;

    return { items, nextCursor };
  }

  async delete(id: string): Promise<boolean> {
    const sql = `DELETE FROM ${this.table} WHERE id = $1`;
    const res = await this.client.query(sql, [id]);
    return (res.rowCount ?? 0) > 0;
  }
}
