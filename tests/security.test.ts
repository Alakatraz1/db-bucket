import { describe, expect, it, vi } from 'vitest';
import {
  InvalidFileTypeError,
  PayloadTooLargeError,
  RateLimitExceededError,
  UnauthorizedError,
  ValidationError,
  sanitizeFilename,
  sanitizeMetadata,
  sanitizeTags,
} from '../src/index.js';
import {
  DbBucket,
  InMemoryAdapter,
  createMemoryRateLimiter,
  detectImageMimeType,
  extractImageDimensions,
} from '../src/server/index.js';
import { makeGif, makeJpeg, makePng, makeWebp, toDataUrl } from './fixtures.js';

describe('Magic-byte validation (Anti-MIME Spoofing)', () => {
  it('accepts valid PNG, JPEG, WebP, and GIF binary payloads and extracts dimensions', async () => {
    const adapter = new InMemoryAdapter();
    const bucket = new DbBucket({ adapter });

    const png = await bucket.upload(makePng(64, 48), { originalName: 'photo.png' });
    expect(png.mimeType).toBe('image/png');
    expect(png.width).toBe(64);
    expect(png.height).toBe(48);

    const jpg = await bucket.upload(makeJpeg(120, 80), { originalName: 'pic.jpg' });
    expect(jpg.mimeType).toBe('image/jpeg');
    expect(jpg.width).toBe(120);
    expect(jpg.height).toBe(80);

    const webp = await bucket.upload(makeWebp(200, 100), { originalName: 'hero.webp' });
    expect(webp.mimeType).toBe('image/webp');
    expect(webp.width).toBe(200);
    expect(webp.height).toBe(100);

    const gif = await bucket.upload(makeGif(32, 24), { originalName: 'anim.gif' });
    expect(gif.mimeType).toBe('image/gif');
    expect(gif.width).toBe(32);
    expect(gif.height).toBe(24);
  });

  it('derives MIME type from magic bytes even when Data URL lies', async () => {
    const bucket = new DbBucket({ adapter: new InMemoryAdapter() });
    // Real JPEG bytes disguised with a fake PNG Data URL header & .png extension
    const fakeDataUrl = toDataUrl(makeJpeg(50, 50), 'image/png');
    const meta = await bucket.upload(fakeDataUrl, { originalName: 'spoof.png' });
    expect(meta.mimeType).toBe('image/jpeg');
  });

  it('blocks SVG, XML-wrapped SVG, HTML, PHP, and arbitrary text disguised as .png', async () => {
    const bucket = new DbBucket({ adapter: new InMemoryAdapter() });
    const payloads = [
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      '<?xml version="1.0"?><svg onload="alert(1)"></svg>',
      '<!DOCTYPE html><html><script>fetch("//evil")</script></html>',
      '<?php system($_GET["cmd"]); ?>',
      'not an image at all',
    ];

    for (const raw of payloads) {
      const disguised = new TextEncoder().encode(raw);
      await expect(
        bucket.upload(disguised, { originalName: 'innocent.png' }),
      ).rejects.toThrow(InvalidFileTypeError);

      // Even wrapped in a fake image/png Base64 data URL
      await expect(
        bucket.upload(toDataUrl(disguised, 'image/png'), { originalName: 'innocent.png' }),
      ).rejects.toThrow(InvalidFileTypeError);
    }

    // Inline non-base64 SVG data URL
    await expect(
      bucket.upload('data:image/svg+xml,<svg onload=alert(1)></svg>'),
    ).rejects.toThrow(InvalidFileTypeError);

    expect(detectImageMimeType(new TextEncoder().encode('<svg></svg>'))).toBeNull();
    expect(extractImageDimensions(makePng(10, 20), 'image/png')).toEqual({ width: 10, height: 20 });
  });

  it('rejects empty payloads and disallowed allowedMimeTypes', async () => {
    const bucket = new DbBucket({
      adapter: new InMemoryAdapter(),
      allowedMimeTypes: ['image/webp'],
    });
    await expect(bucket.upload(new Uint8Array(0))).rejects.toThrow(InvalidFileTypeError);
    await expect(bucket.upload(makePng())).rejects.toThrow(InvalidFileTypeError);
    await expect(bucket.upload(makeWebp())).resolves.toMatchObject({ mimeType: 'image/webp' });
  });
});

describe('Payload size, dimensions & rate-limit protections', () => {
  it('rejects oversized Base64 strings before decoding and oversized binary/Blob payloads', async () => {
    const bucket = new DbBucket({
      adapter: new InMemoryAdapter(),
      maxFileSizeBytes: 128,
    });

    const tooBig = new Uint8Array(129);
    tooBig.set(makePng().subarray(0, 8));
    await expect(bucket.upload(tooBig)).rejects.toThrow(PayloadTooLargeError);

    const bigBase64 = `data:image/png;base64,${Buffer.alloc(200, 0x41).toString('base64')}`;
    await expect(bucket.upload(bigBase64)).rejects.toThrow(PayloadTooLargeError);

    const bigBlob = new Blob([tooBig], { type: 'image/png' });
    await expect(bucket.upload(bigBlob)).rejects.toThrow(PayloadTooLargeError);
  });

  it('enforces maxWidth and maxHeight limits', async () => {
    const bucket = new DbBucket({
      adapter: new InMemoryAdapter(),
      maxWidth: 100,
      maxHeight: 100,
    });
    await expect(bucket.upload(makePng(101, 50))).rejects.toThrow(ValidationError);
    await expect(bucket.upload(makePng(50, 101))).rejects.toThrow(ValidationError);
    await expect(bucket.upload(makePng(100, 100))).resolves.toMatchObject({ width: 100, height: 100 });
  });

  it('throttles abusive uploads with rateLimit hook and createMemoryRateLimiter', async () => {
    const bucket = new DbBucket({
      adapter: new InMemoryAdapter(),
      rateLimit: createMemoryRateLimiter({ maxUploadsPerKey: 2, windowMs: 60_000 }),
    });
    await bucket.upload(makePng(), { ownerId: 'user-1' });
    await bucket.upload(makePng(), { ownerId: 'user-1' });
    await expect(bucket.upload(makePng(), { ownerId: 'user-1' })).rejects.toThrow(
      RateLimitExceededError,
    );
    // Different key is unaffected
    await expect(bucket.upload(makePng(), { ownerId: 'user-2' })).resolves.toBeDefined();
  });
});

describe('Injection, prototype pollution & filename sanitization', () => {
  it('strips __proto__, constructor, prototype, and MongoDB $ / dot keys recursively', () => {
    const malicious = JSON.parse(
      '{"safe":"ok","__proto__":{"polluted":true},"constructor":{"bad":1},"prototype":{"x":1},"$gt":0,"a.b":"dot","nested":{"$ne":null,"keep":42,"__proto__":{"inner":true}}}',
    ) as Record<string, unknown>;

    const clean = sanitizeMetadata(malicious);
    expect(clean).toEqual({ safe: 'ok', nested: { keep: 42 } });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(clean, '$gt')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(clean, 'a.b')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(clean, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(clean, 'constructor')).toBe(false);
  });

  it('sanitizes tags and rejects invalid metadata top-level types', () => {
    expect(sanitizeTags(['  avatar ', '$where', 'avatar', 'line\r\nbreak', '__proto__', 'ok'])).toEqual([
      'avatar',
      'where',
      'linebreak',
      'ok',
    ]);
    expect(() => sanitizeMetadata('not-object' as unknown as Record<string, unknown>)).toThrow(
      ValidationError,
    );
  });

  it('sanitizes path traversal, quotes, semicolons, and CRLF header injection in filenames', () => {
    expect(sanitizeFilename('../../etc/passwd', 'image/png')).toBe('passwd');
    expect(sanitizeFilename('..\\..\\secret\\img.jpg', 'image/jpeg')).toBe('img.jpg');
    expect(sanitizeFilename('evil"\r\nX-Injected: 1;a.png', 'image/png')).toBe('evilX-Injected_1a.png');
    expect(sanitizeFilename('../../../', 'image/webp')).toBe('image.webp');
    expect(sanitizeFilename(undefined, 'image/gif')).toBe('image.gif');
  });

  it('rejects malformed IDs before calling the database adapter', async () => {
    const adapter = new InMemoryAdapter();
    const findSpy = vi.spyOn(adapter, 'findById');
    const metaSpy = vi.spyOn(adapter, 'findMetadataById');
    const delSpy = vi.spyOn(adapter, 'delete');
    const bucket = new DbBucket({ adapter });

    const badIds = ["' OR 1=1 --", '../secret', '{"$ne":null}', '', 'not-a-uuid', 'abc\r\n'];
    for (const id of badIds) {
      await expect(bucket.get(id)).rejects.toThrow(ValidationError);
      await expect(bucket.getMetadata(id)).rejects.toThrow(ValidationError);
      await expect(bucket.serve(id)).rejects.toThrow(ValidationError);
      await expect(bucket.delete(id)).rejects.toThrow(ValidationError);
      await expect(bucket.query({ cursor: id })).rejects.toThrow(ValidationError);
    }

    expect(findSpy).not.toHaveBeenCalled();
    expect(metaSpy).not.toHaveBeenCalled();
    expect(delSpy).not.toHaveBeenCalled();
  });
});

describe('Authorization hook (Anti-IDOR)', () => {
  it('blocks unauthorized get, getMetadata, serve, and delete requests', async () => {
    type Ctx = { userId: string; role: 'user' | 'admin' };
    const bucket = new DbBucket<Ctx>({
      adapter: new InMemoryAdapter(),
      authorize: (record, ctx) => {
        if (!ctx) return false;
        return ctx.role === 'admin' || record.ownerId === ctx.userId;
      },
    });

    const uploaded = await bucket.upload(makePng(), {
      ownerId: 'owner-1',
      context: { userId: 'owner-1', role: 'user' },
    });

    const intruder: Ctx = { userId: 'attacker', role: 'user' };
    const owner: Ctx = { userId: 'owner-1', role: 'user' };
    const admin: Ctx = { userId: 'root', role: 'admin' };

    await expect(bucket.get(uploaded.id, intruder)).rejects.toThrow(UnauthorizedError);
    await expect(bucket.getMetadata(uploaded.id, intruder)).rejects.toThrow(UnauthorizedError);
    await expect(bucket.serve(uploaded.id, undefined, intruder)).rejects.toThrow(UnauthorizedError);
    await expect(bucket.delete(uploaded.id, intruder)).rejects.toThrow(UnauthorizedError);

    await expect(bucket.get(uploaded.id, owner)).resolves.toMatchObject({ id: uploaded.id });
    await expect(bucket.serve(uploaded.id, undefined, admin)).resolves.toHaveProperty('status', 200);
    await expect(bucket.delete(uploaded.id, owner)).resolves.toBe(true);
  });
});
