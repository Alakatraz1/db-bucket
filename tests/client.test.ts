import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareBlobUpload, uploadPreparedImage } from '../src/client/index.js';
import { InvalidFileTypeError, PayloadTooLargeError } from '../src/index.js';
import { makePng } from './fixtures.js';

describe('Client utilities (prepareBlobUpload & uploadPreparedImage)', () => {
  const originalOffscreen = globalThis.OffscreenCanvas;
  const originalCreateBitmap = globalThis.createImageBitmap;
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.OffscreenCanvas = originalOffscreen;
    globalThis.createImageBitmap = originalCreateBitmap;
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('rejects non-image files, SVGs, and oversized raw inputs', async () => {
    const svg = new File(['<svg><script>alert(1)</script></svg>'], 'evil.svg', {
      type: 'image/svg+xml',
    });
    await expect(prepareBlobUpload(svg)).rejects.toThrow(InvalidFileTypeError);

    const txt = new File(['hello'], 'notes.txt', { type: 'text/plain' });
    await expect(prepareBlobUpload(txt)).rejects.toThrow(InvalidFileTypeError);

    const huge = new File([new Uint8Array(100)], 'huge.png', { type: 'image/png' });
    await expect(prepareBlobUpload(huge, { maxInputSizeBytes: 50 })).rejects.toThrow(
      PayloadTooLargeError,
    );
  });

  it('downscales proportionally to maxDimension and converts to WebP (with JPEG fallback)', async () => {
    const drawImage = vi.fn();
    let webpSupported = true;
    let lastCanvasSize = { w: 0, h: 0 };

    class MockOffscreenCanvas {
      width: number;
      height: number;
      constructor(w: number, h: number) {
        this.width = w;
        this.height = h;
        lastCanvasSize = { w, h };
      }
      getContext() {
        return { drawImage };
      }
      async convertToBlob(opts: { type: string }) {
        if (opts.type === 'image/webp' && !webpSupported) {
          return new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
        }
        return new Blob([new Uint8Array([0x52, 0x49, 0x46, 0x46])], { type: opts.type });
      }
    }

    globalThis.OffscreenCanvas = MockOffscreenCanvas as unknown as typeof OffscreenCanvas;
    globalThis.createImageBitmap = vi.fn(async () => ({
      width: 1600,
      height: 800,
      close: vi.fn(),
    })) as unknown as typeof createImageBitmap;

    const input = new File([new Uint8Array(makePng())], 'vacation photo.png', { type: 'image/png' });
    const webp = await prepareBlobUpload(input, { maxDimension: 800, quality: 0.75 });
    expect(lastCanvasSize).toEqual({ w: 800, h: 400 });
    expect(webp.width).toBe(800);
    expect(webp.height).toBe(400);
    expect(webp.mimeType).toBe('image/webp');
    expect(webp.originalName).toBe('vacation_photo.webp');
    expect(webp.data).toBeInstanceOf(Uint8Array);
    expect(drawImage).toHaveBeenCalledTimes(1);

    // Simulate older browser without WebP encoding -> automatic JPEG fallback
    webpSupported = false;
    const jpeg = await prepareBlobUpload(input, { maxDimension: 800, quality: 0.75 });
    expect(jpeg.mimeType).toBe('image/jpeg');
    expect(jpeg.originalName).toBe('vacation_photo.jpg');

    // Upload helper sends raw binary FormData (never Base64)
    const fetchMock = vi.fn(async () => new Response('ok', { status: 201 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await uploadPreparedImage('/api/images', webp, {
      ownerId: 'u1',
      tags: ['profile'],
      metadata: { alt: 'hi' },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.body).toBeInstanceOf(FormData);
    const fileEntry = (init.body as FormData).get('file') as File;
    expect(fileEntry.type).toBe('image/webp');
  });
});
