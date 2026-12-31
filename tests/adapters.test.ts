import { describe, expect, it, vi } from 'vitest';
import { MongoDBAdapter, type MongoCollectionLike } from '../src/adapters/mongodb.js';
import { PostgresAdapter, type PostgresClientLike } from '../src/adapters/postgres.js';
import { PrismaAdapter, type PrismaImageDelegateLike } from '../src/adapters/prisma.js';
import { SQLiteAdapter, type SQLiteDatabaseLike } from '../src/adapters/sqlite.js';
import { ValidationError, type ImageRecord } from '../src/index.js';
import { makePng } from './fixtures.js';

function makeRecord(id: string, overrides?: Partial<ImageRecord>): ImageRecord {
  const data = makePng(32, 32);
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    id,
    mimeType: 'image/png',
    sizeBytes: data.byteLength,
    sha256: 'a'.repeat(64),
    originalName: 'test.png',
    width: 32,
    height: 32,
    ownerId: 'user-1',
    tags: ['avatar', 'profile'],
    metadata: { alt: 'Profile photo' },
    createdAt: now,
    updatedAt: now,
    data,
    ...overrides,
  };
}

describe('MongoDBAdapter', () => {
  it('stores native BSON Binary (never Base64) and projects { data: 0 } on metadata queries', async () => {
    const docs = new Map<string, Record<string, unknown>>();
    const findOne = vi.fn(async (filter: Record<string, unknown>, opts?: { projection?: Record<string, 0 | 1> }) => {
      const doc = typeof filter._id === 'string' ? docs.get(filter._id) : [...docs.values()].find((d) => d.sha256 === filter.sha256);
      if (!doc) return null;
      if (opts?.projection?.data === 0) {
        const { data: _d, ...rest } = doc;
        return rest;
      }
      return doc;
    });

    const collection: MongoCollectionLike = {
      insertOne: vi.fn(async (doc) => {
        docs.set(String(doc._id), doc);
      }),
      findOne,
      find: vi.fn((filter, opts) => {
        const list = [...docs.values()].filter((d) => {
          if (filter.ownerId && d.ownerId !== filter.ownerId) return false;
          if (filter._id && typeof filter._id === 'object' && '$lt' in filter._id) {
            return String(d._id) < String((filter._id as { $lt: string }).$lt);
          }
          return true;
        });
        return {
          sort: () => ({
            limit: (n: number) => ({
              toArray: async () =>
                list
                  .sort((a, b) => String(b._id).localeCompare(String(a._id)))
                  .slice(0, n)
                  .map((d) => {
                    if (opts?.projection?.data === 0) {
                      const { data: _d, ...rest } = d;
                      return rest;
                    }
                    return d;
                  }),
            }),
          }),
        };
      }),
      deleteOne: vi.fn(async (filter) => ({ deletedCount: docs.delete(String(filter._id)) ? 1 : 0 })),
      createIndex: vi.fn(async () => 'ok'),
    };

    class FakeBinary {
      public readonly buffer: Uint8Array;
      public readonly subType: number;
      constructor(buf: Uint8Array, subType = 0) {
        this.buffer = buf;
        this.subType = subType;
      }
      value() {
        return this.buffer;
      }
    }

    const adapter = new MongoDBAdapter({ collection, Binary: FakeBinary });
    await adapter.ensureIndexes();

    const r1 = makeRecord('000000000000000000000001');
    const r2 = makeRecord('000000000000000000000002');
    await adapter.insert(r1);
    await adapter.insert(r2);

    const stored = docs.get(r1.id)!;
    expect(stored.data).toBeInstanceOf(FakeBinary);
    expect(typeof stored.data).not.toBe('string');

    const meta = await adapter.findMetadataById(r1.id);
    expect(meta).not.toBeNull();
    expect('data' in meta!).toBe(false);
    expect(findOne).toHaveBeenCalledWith({ _id: r1.id }, { projection: { data: 0 } });

    const page1 = await adapter.query({ limit: 1, ownerId: 'user-1', tags: ['avatar'] });
    expect(page1.items).toHaveLength(1);
    expect(page1.items[0]!.id).toBe(r2.id);
    expect(page1.nextCursor).toBe(r2.id);
    expect('data' in page1.items[0]!).toBe(false);

    const page2 = await adapter.query({ limit: 1, cursor: page1.nextCursor! });
    expect(page2.items.map((i) => i.id)).toEqual([r1.id]);
    expect(page2.nextCursor).toBeNull();

    const full = await adapter.findById(r1.id);
    expect(full!.data).toEqual(r1.data);
    expect(await adapter.delete(r1.id)).toBe(true);
  });
});

describe('PostgresAdapter', () => {
  it('uses parameterized $1 queries, stores BYTEA binary, excludes data on metadata queries, and rejects bad table names', async () => {
    expect(() => new PostgresAdapter({ client: { query: async () => ({ rows: [] }) }, tableName: 'images; DROP TABLE users;--' })).toThrow(
      ValidationError,
    );

    const calls: Array<{ text: string; values?: unknown[] }> = [];
    const rows = new Map<string, Record<string, unknown>>();

    const client: PostgresClientLike = {
      query: async (text, values) => {
        calls.push({ text, values });
        if (text.startsWith('INSERT')) {
          const [id, mime_type, size_bytes, sha256, original_name, width, height, owner_id, tags, metadata, created_at, updated_at, data] = values!;
          const row = {
            id,
            mime_type,
            size_bytes,
            sha256,
            original_name,
            width,
            height,
            owner_id,
            tags,
            metadata: JSON.parse(String(metadata)),
            created_at,
            updated_at,
            data,
          };
          rows.set(String(id), row);
          const { data: _d, ...meta } = row;
          return { rows: [meta], rowCount: 1 };
        }
        if (text.includes('SELECT') && text.includes('WHERE id = $1')) {
          const found = rows.get(String(values![0]));
          if (!found) return { rows: [], rowCount: 0 };
          if (text.includes(', data FROM')) return { rows: [found], rowCount: 1 };
          const { data: _d, ...meta } = found;
          return { rows: [meta], rowCount: 1 };
        }
        if (text.includes('SELECT') && text.includes('ORDER BY id DESC')) {
          return {
            rows: [...rows.values()].map(({ data: _d, ...meta }) => meta),
            rowCount: rows.size,
          };
        }
        if (text.startsWith('DELETE')) {
          const ok = rows.delete(String(values![0]));
          return { rows: [], rowCount: ok ? 1 : 0 };
        }
        return { rows: [], rowCount: 0 };
      },
    };

    const adapter = new PostgresAdapter({ client, tableName: 'app_images' });
    await adapter.ensureSchema();

    const rec = makeRecord('11111111-1111-4111-8111-111111111111');
    await adapter.insert(rec);
    const insertCall = calls.find((c) => c.text.startsWith('INSERT'))!;
    expect(insertCall.text).toContain('$13');
    expect(insertCall.values![12]).toBeInstanceOf(Uint8Array);

    const meta = await adapter.findMetadataById(rec.id);
    expect('data' in meta!).toBe(false);
    const metaSql = calls[calls.length - 1]!.text;
    expect(metaSql).not.toMatch(/\bdata\b/);

    const queryRes = await adapter.query({ limit: 10, ownerId: "x' OR '1'='1", tags: ['avatar'] });
    expect(queryRes.items).toHaveLength(1);
    const qCall = calls[calls.length - 1]!;
    expect(qCall.text).not.toContain("OR '1'='1");
    expect(qCall.text).toContain('owner_id = $1');
    expect(qCall.text).toContain('tags @> $2::text[]');
    expect(qCall.text).not.toContain(', data');

    const full = await adapter.findById(rec.id);
    expect(full!.data).toEqual(rec.data);
    expect(await adapter.delete(rec.id)).toBe(true);
  });
});

describe('SQLiteAdapter', () => {
  it('uses parameterized ? queries, stores BLOB binary, and excludes data in metadata queries', async () => {
    expect(() => new SQLiteAdapter({ db: { prepare: () => ({ run: () => ({ changes: 0 }), get: () => undefined, all: () => [] }), exec: () => undefined }, tableName: 'bad-name!' })).toThrow(
      ValidationError,
    );

    const sqlLog: Array<{ sql: string; params: unknown[] }> = [];
    const rows = new Map<string, Record<string, unknown>>();

    const db: SQLiteDatabaseLike = {
      exec: vi.fn((sql) => {
        sqlLog.push({ sql, params: [] });
      }),
      prepare: (sql) => ({
        run: (...params) => {
          sqlLog.push({ sql, params });
          if (sql.startsWith('INSERT')) {
            const [id, mime_type, size_bytes, sha256, original_name, width, height, owner_id, tags, metadata, created_at, updated_at, data] = params;
            rows.set(String(id), { id, mime_type, size_bytes, sha256, original_name, width, height, owner_id, tags, metadata, created_at, updated_at, data });
            return { changes: 1 };
          }
          if (sql.startsWith('DELETE')) {
            return { changes: rows.delete(String(params[0])) ? 1 : 0 };
          }
          return { changes: 0 };
        },
        get: (...params) => {
          sqlLog.push({ sql, params });
          const found = rows.get(String(params[0]));
          if (!found) return undefined;
          if (sql.includes(', data FROM')) return found;
          const { data: _d, ...meta } = found;
          return meta;
        },
        all: (...params) => {
          sqlLog.push({ sql, params });
          return [...rows.values()].map(({ data: _d, ...meta }) => meta);
        },
      }),
    };

    const adapter = new SQLiteAdapter({ db });
    adapter.ensureSchema();
    const rec = makeRecord('22222222-2222-4222-8222-222222222222');
    await adapter.insert(rec);

    const insertEntry = sqlLog.find((e) => e.sql.startsWith('INSERT'))!;
    expect(insertEntry.params[12]).toBeInstanceOf(Uint8Array);
    expect(insertEntry.sql).toContain('VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');

    const meta = await adapter.findMetadataById(rec.id);
    expect(meta?.tags).toEqual(['avatar', 'profile']);
    expect('data' in meta!).toBe(false);
    expect(sqlLog[sqlLog.length - 1]!.sql).not.toMatch(/\bdata\b/);

    const q = await adapter.query({ limit: 5, tags: ['avatar'] });
    expect(q.items).toHaveLength(1);
    const qSql = sqlLog[sqlLog.length - 1]!.sql;
    expect(qSql).toContain('json_each(tags)');
    expect(qSql).not.toContain(', data');

    const full = await adapter.findById(rec.id);
    expect(full!.data).toEqual(rec.data);
    expect(await adapter.delete(rec.id)).toBe(true);
  });
});

describe('PrismaAdapter', () => {
  it('stores Bytes binary and explicitly omits data in select on metadata/query operations', async () => {
    const rows = new Map<string, Record<string, unknown>>();
    const model: PrismaImageDelegateLike = {
      create: vi.fn(async ({ data, select }) => {
        rows.set(String(data.id), data);
        expect(select?.data).toBeUndefined();
        const { data: _d, ...meta } = data;
        return meta;
      }),
      findUnique: vi.fn(async ({ where, select }) => {
        const found = rows.get(String(where.id));
        if (!found) return null;
        if (select?.data) return found;
        const { data: _d, ...meta } = found;
        return meta;
      }),
      findFirst: vi.fn(async ({ select }) => {
        expect(select?.data).toBeUndefined();
        const first = [...rows.values()][0];
        if (!first) return null;
        const { data: _d, ...meta } = first;
        return meta;
      }),
      findMany: vi.fn(async ({ select }) => {
        expect(select?.data).toBeUndefined();
        return [...rows.values()].map(({ data: _d, ...meta }) => meta);
      }),
      deleteMany: vi.fn(async ({ where }) => ({
        count: rows.delete(String(where.id)) ? 1 : 0,
      })),
    };

    const adapter = new PrismaAdapter({ model });
    const rec = makeRecord('33333333-3333-4333-8333-333333333333');
    const inserted = await adapter.insert(rec);
    expect('data' in inserted).toBe(false);
    expect(rows.get(rec.id)!.data).toBeInstanceOf(Uint8Array);

    const meta = await adapter.findMetadataById(rec.id);
    expect('data' in meta!).toBe(false);

    const q = await adapter.query({ limit: 10, tags: ['avatar'] });
    expect(q.items).toHaveLength(1);
    expect('data' in q.items[0]!).toBe(false);

    const full = await adapter.findById(rec.id);
    expect(full!.data).toEqual(rec.data);
    expect(await adapter.delete(rec.id)).toBe(true);
  });
});
