import { ValidationError } from '../shared/errors.js';
import type {
  AllowedImageMimeType,
  DbBucketAdapter,
  ImageMetadata,
  ImageRecord,
  NormalizedQueryOptions,
  QueryResult,
} from '../shared/types.js';

/** Minimal structural interface matching a `better-sqlite3` `Statement`. */
export interface SQLiteStatementLike {
  run(...params: unknown[]): { changes: number };
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Record<string, unknown>[];
}

/** Minimal structural interface matching a `better-sqlite3` `Database`. */
export interface SQLiteDatabaseLike {
  prepare(sql: string): SQLiteStatementLike;
  exec(sql: string): unknown;
}

export interface SQLiteAdapterOptions {
  /** A `better-sqlite3` `Database` instance. */
  db: SQLiteDatabaseLike;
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

export function getSqliteSchemaSql(tableName = 'db_bucket_images'): string {
  const table = assertSafeTableName(tableName);
  return `CREATE TABLE IF NOT EXISTS ${table} (
  id TEXT PRIMARY KEY,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  original_name TEXT NOT NULL,
  width INTEGER,
  height INTEGER,
  owner_id TEXT,
  tags TEXT NOT NULL DEFAULT '[]',
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  data BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_${table}_sha256 ON ${table} (sha256, owner_id);
CREATE INDEX IF NOT EXISTS idx_${table}_owner_created ON ${table} (owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_${table}_mime ON ${table} (mime_type);`;
}

export const SQLITE_SCHEMA_SQL = getSqliteSchemaSql('db_bucket_images');

function safeParseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function toBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) {
    const out = new Uint8Array(value.byteLength);
    out.set(value);
    return out;
  }
  throw new TypeError('Stored SQLite `data` column is not a valid BLOB.');
}

function rowToMetadata(row: Record<string, unknown>): ImageMetadata {
  const tagsRaw = safeParseJson<unknown>(row.tags, []);
  const metaRaw = safeParseJson<unknown>(row.metadata, {});

  return {
    id: String(row.id),
    mimeType: row.mime_type as AllowedImageMimeType,
    sizeBytes: Number(row.size_bytes),
    sha256: String(row.sha256),
    originalName: String(row.original_name),
    ...(typeof row.width === 'number' ? { width: row.width } : {}),
    ...(typeof row.height === 'number' ? { height: row.height } : {}),
    ...(typeof row.owner_id === 'string' ? { ownerId: row.owner_id } : {}),
    tags: Array.isArray(tagsRaw) ? tagsRaw.map(String) : [],
    metadata:
      metaRaw && typeof metaRaw === 'object' && !Array.isArray(metaRaw)
        ? (metaRaw as Record<string, unknown>)
        : {},
    createdAt: new Date(Number(row.created_at)),
    updatedAt: new Date(Number(row.updated_at)),
  };
}

/**
 * SQLite adapter using strictly parameterized `?` queries and native `BLOB` storage.
 * Works directly with `better-sqlite3` and never loads `data` during metadata queries.
 */
export class SQLiteAdapter implements DbBucketAdapter {
  private readonly db: SQLiteDatabaseLike;
  private readonly table: string;

  constructor(options: SQLiteAdapterOptions) {
    this.db = options.db;
    this.table = assertSafeTableName(options.tableName ?? 'db_bucket_images');
  }

  /** Creates the table and recommended indexes if they do not exist. */
  ensureSchema(): void {
    this.db.exec(getSqliteSchemaSql(this.table));
  }

  async insert(record: ImageRecord): Promise<ImageMetadata> {
    const blobParam =
      typeof Buffer !== 'undefined'
        ? Buffer.from(record.data.buffer, record.data.byteOffset, record.data.byteLength)
        : new Uint8Array(record.data);

    const stmt = this.db.prepare(
      `INSERT INTO ${this.table}
        (id, mime_type, size_bytes, sha256, original_name, width, height, owner_id, tags, metadata, created_at, updated_at, data)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    stmt.run(
      record.id,
      record.mimeType,
      record.sizeBytes,
      record.sha256,
      record.originalName,
      record.width ?? null,
      record.height ?? null,
      record.ownerId ?? null,
      JSON.stringify(record.tags),
      JSON.stringify(record.metadata),
      record.createdAt.getTime(),
      record.updatedAt.getTime(),
      blobParam,
    );

    const { data: _omit, ...meta } = record;
    return meta;
  }

  async findById(id: string): Promise<ImageRecord | null> {
    const stmt = this.db.prepare(
      `SELECT ${METADATA_COLUMNS}, data FROM ${this.table} WHERE id = ? LIMIT 1`,
    );
    const row = stmt.get(id);
    if (!row) return null;
    return {
      ...rowToMetadata(row),
      data: toBytes(row.data),
    };
  }

  async findMetadataById(id: string): Promise<ImageMetadata | null> {
    const stmt = this.db.prepare(
      `SELECT ${METADATA_COLUMNS} FROM ${this.table} WHERE id = ? LIMIT 1`,
    );
    const row = stmt.get(id);
    if (!row) return null;
    return rowToMetadata(row);
  }

  async findByHash(sha256: string, ownerId?: string): Promise<ImageMetadata | null> {
    if (ownerId !== undefined) {
      const stmt = this.db.prepare(
        `SELECT ${METADATA_COLUMNS} FROM ${this.table} WHERE sha256 = ? AND owner_id = ? LIMIT 1`,
      );
      const row = stmt.get(sha256, ownerId);
      return row ? rowToMetadata(row) : null;
    }
    const stmt = this.db.prepare(
      `SELECT ${METADATA_COLUMNS} FROM ${this.table} WHERE sha256 = ? LIMIT 1`,
    );
    const row = stmt.get(sha256);
    return row ? rowToMetadata(row) : null;
  }

  async query(options: NormalizedQueryOptions): Promise<QueryResult> {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (options.ownerId !== undefined) {
      conditions.push('owner_id = ?');
      params.push(options.ownerId);
    }
    if (options.mimeType !== undefined) {
      conditions.push('mime_type = ?');
      params.push(options.mimeType);
    }
    if (options.tags && options.tags.length > 0) {
      for (const tag of options.tags) {
        conditions.push('EXISTS (SELECT 1 FROM json_each(tags) WHERE value = ?)');
        params.push(tag);
      }
    }
    if (options.cursor !== undefined) {
      conditions.push('id < ?');
      params.push(options.cursor);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    params.push(options.limit + 1);

    const stmt = this.db.prepare(
      `SELECT ${METADATA_COLUMNS} FROM ${this.table} ${whereClause} ORDER BY id DESC LIMIT ?`,
    );
    const rows = stmt.all(...params);

    const hasMore = rows.length > options.limit;
    const page = hasMore ? rows.slice(0, options.limit) : rows;
    const items = page.map(rowToMetadata);
    const nextCursor = hasMore ? items[items.length - 1]!.id : null;

    return { items, nextCursor };
  }

  async delete(id: string): Promise<boolean> {
    const stmt = this.db.prepare(`DELETE FROM ${this.table} WHERE id = ?`);
    const info = stmt.run(id);
    return info.changes > 0;
  }
}
