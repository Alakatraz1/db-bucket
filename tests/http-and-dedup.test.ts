import { describe, expect, it, vi } from 'vitest';
import { DbBucketError, NotFoundError } from '../src/index.js';
import {
  DEFAULT_CACHE_CONTROL,
  DEFAULT_IMAGE_CSP,
  DbBucket,
  InMemoryAdapter,
  createImageResponse,
  matchesIfNoneMatch,
  writeNodeImageResponse,
} from '../src/server/index.js';
import { makeJpeg, makePng } from './fixtures.js';

describe('HTTP serving headers & ETag / 304 Not Modified', () => {
  it('sets all required anti-XSS, anti-sniffing, disposition, cache, and ETag headers', async () => {
    const adapter = new InMemoryAdapter();
    const bucket = new DbBucket({ adapter });
    const pngBytes = makePng(80, 60);

    const meta = await bucket.upload(pngBytes, {
      originalName: '../../evil"name\r\n.png',
    });

    const res = await bucket.serve(meta.id);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/png');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('Content-Security-Policy')).toBe(DEFAULT_IMAGE_CSP);
    expect(res.headers.get('Content-Disposition')).toBe('inline; filename="evilname.png"');
    expect(res.headers.get('Cache-Control')).toBe(DEFAULT_CACHE_CONTROL);
    expect(res.headers.get('ETag')).toBe(`"${meta.sha256}"`);
    expect(res.headers.get('Content-Length')).toBe(String(pngBytes.byteLength));

    const body = new Uint8Array(await res.arrayBuffer());
    expect(body).toEqual(pngBytes);
  });

  it('returns 304 Not Modified on matching ETag WITHOUT loading the binary blob', async () => {
    const adapter = new InMemoryAdapter();
    const findByIdSpy = vi.spyOn(adapter, 'findById');
    const bucket = new DbBucket({ adapter });

    const meta = await bucket.upload(makePng(), { originalName: 'avatar.png' });

    const cases = [
      `"${meta.sha256}"`,
      `W/"${meta.sha256}"`,
      `"other", "${meta.sha256}"`,
      '*',
    ];

    for (const inm of cases) {
      const res = await bucket.serve(meta.id, {
        headers: { 'If-None-Match': inm },
      });
      expect(res.status).toBe(304);
      expect(res.headers.get('ETag')).toBe(`"${meta.sha256}"`);
      expect((await res.arrayBuffer()).byteLength).toBe(0);
    }

    // Crucial optimization: none of the 304 responses touched the binary blob query!
    expect(findByIdSpy).not.toHaveBeenCalled();

    // Non-matching ETag returns 200 with full bytes
    const miss = await bucket.serve(meta.id, {
      request: { headers: new Headers({ 'if-none-match': '"deadbeef"' }) },
    });
    expect(miss.status).toBe(200);
    expect(findByIdSpy).toHaveBeenCalledTimes(1);
  });

  it('supports createImageResponse and writeNodeImageResponse for Express', async () => {
    const bucket = new DbBucket({ adapter: new InMemoryAdapter() });
    const meta = await bucket.upload(makeJpeg(10, 10), { originalName: 'pic.jpg' });
    const record = await bucket.get(meta.id);

    const webRes = createImageResponse(record, { disposition: 'attachment' });
    expect(webRes.headers.get('Content-Disposition')).toBe('attachment; filename="pic.jpg"');

    expect(matchesIfNoneMatch(record.sha256, `W/"${record.sha256}"`)).toBe(true);
    expect(matchesIfNoneMatch(record.sha256, '"different"')).toBe(false);

    const setHeaders: Record<string, unknown> = {};
    let sentChunk: Uint8Array | undefined;
    const mockRes = {
      statusCode: 0,
      setHeader(name: string, value: string | number | readonly string[]) {
        setHeaders[name] = value;
      },
      end(chunk?: Uint8Array) {
        sentChunk = chunk;
      },
    };

    writeNodeImageResponse(mockRes, record);
    expect(mockRes.statusCode).toBe(200);
    expect(setHeaders['X-Content-Type-Options']).toBe('nosniff');
    expect(sentChunk).toEqual(record.data);

    writeNodeImageResponse(mockRes, record, { 'if-none-match': `"${record.sha256}"` });
    expect(mockRes.statusCode).toBe(304);
  });
});

describe('SHA-256 integrity, deduplication & S3/R2 migration', () => {
  it('deduplicates identical binary payloads when deduplicate: true', async () => {
    const adapter = new InMemoryAdapter();
    const bucket = new DbBucket({ adapter, deduplicate: true });
    const bytes = makePng(40, 40);

    const first = await bucket.upload(bytes, { ownerId: 'u1', originalName: 'a.png' });
    const second = await bucket.upload(bytes, { ownerId: 'u1', originalName: 'b.png' });
    expect(second.id).toBe(first.id);
    expect(second.sha256).toBe(first.sha256);

    // Different owner gets a distinct record
    const otherOwner = await bucket.upload(bytes, { ownerId: 'u2', originalName: 'c.png' });
    expect(otherOwner.id).not.toBe(first.id);
  });

  it('detects tampered binary blobs when verifyIntegrity: true', async () => {
    const adapter = new InMemoryAdapter();
    const bucket = new DbBucket({ adapter, verifyIntegrity: true });
    const meta = await bucket.upload(makePng(16, 16));

    // Corrupt stored bytes directly behind the adapter
    const raw = (adapter as unknown as { store: Map<string, { data: Uint8Array }> }).store.get(
      meta.id,
    )!;
    raw.data[0] = raw.data[0]! ^ 0xff;

    await expect(bucket.get(meta.id)).rejects.toThrow(DbBucketError);
    await expect(bucket.serve(meta.id)).rejects.toThrow(DbBucketError);
  });

  it('throws NotFoundError for missing valid IDs', async () => {
    const bucket = new DbBucket({ adapter: new InMemoryAdapter() });
    const missingId = '11111111-1111-4111-8111-111111111111';
    await expect(bucket.get(missingId)).rejects.toThrow(NotFoundError);
    await expect(bucket.getMetadata(missingId)).rejects.toThrow(NotFoundError);
    await expect(bucket.serve(missingId)).rejects.toThrow(NotFoundError);
    await expect(bucket.delete(missingId)).rejects.toThrow(NotFoundError);
  });

  it('streams all images via exportAll() and migrateTo() across cursor pages', async () => {
    const bucket = new DbBucket({ adapter: new InMemoryAdapter() });
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const m = await bucket.upload(makePng(10 + i, 10), {
        originalName: `img-${i}.png`,
        tags: ['batch'],
      });
      ids.push(m.id);
    }

    const exported: string[] = [];
    for await (const rec of bucket.exportAll({ batchSize: 2 })) {
      expect(rec.data).toBeInstanceOf(Uint8Array);
      exported.push(rec.id);
    }
    expect(exported.sort()).toEqual(ids.sort());

    const migrated: string[] = [];
    const summary = await bucket.migrateTo(
      async (rec) => {
        migrated.push(rec.id);
      },
      { batchSize: 2 },
    );
    expect(summary.processed).toBe(5);
    expect(summary.totalBytes).toBe(5 * makePng(10, 10).byteLength);
    expect(migrated.length).toBe(5);
  });
});
