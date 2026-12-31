import { InvalidFileTypeError, PayloadTooLargeError, ValidationError } from '../shared/errors.js';
import type {
  PreparedBlobUpload,
  PrepareUploadOptions,
  UploadPreparedOptions,
} from '../shared/types.js';
import { sanitizeFilename } from '../shared/validation.js';

const DEFAULT_MAX_DIMENSION = 800;
const DEFAULT_QUALITY = 0.75;
const DEFAULT_MAX_INPUT_SIZE_BYTES = 20 * 1024 * 1024; // 20 MB raw pre-compression guard

function computeTargetDimensions(
  srcWidth: number,
  srcHeight: number,
  maxDimension: number,
): { width: number; height: number } {
  if (srcWidth <= 0 || srcHeight <= 0) {
    throw new InvalidFileTypeError('Image has invalid dimensions.');
  }
  const largest = Math.max(srcWidth, srcHeight);
  if (largest <= maxDimension) {
    return { width: srcWidth, height: srcHeight };
  }
  const scale = maxDimension / largest;
  return {
    width: Math.max(1, Math.round(srcWidth * scale)),
    height: Math.max(1, Math.round(srcHeight * scale)),
  };
}

function replaceExtension(filename: string, mimeType: 'image/webp' | 'image/jpeg'): string {
  const ext = mimeType === 'image/webp' ? 'webp' : 'jpg';
  const base = filename.replace(/\.[^.]+$/, '');
  return sanitizeFilename(`${base || 'image'}.${ext}`, mimeType);
}

async function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: 'image/webp' | 'image/jpeg',
  quality: number,
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

async function compressWithOffscreenCanvas(
  file: Blob,
  maxDimension: number,
  quality: number,
  preferredFormat: 'image/webp' | 'image/jpeg',
): Promise<{ blob: Blob; mimeType: 'image/webp' | 'image/jpeg'; width: number; height: number }> {
  const bitmap = await createImageBitmap(file);
  try {
    const { width, height } = computeTargetDimensions(bitmap.width, bitmap.height, maxDimension);
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not acquire 2D context on OffscreenCanvas.');
    }
    ctx.drawImage(bitmap, 0, 0, width, height);

    let blob: Blob | null = null;
    try {
      blob = await canvas.convertToBlob({ type: preferredFormat, quality });
    } catch {
      blob = null;
    }

    // Automatic JPEG fallback when browser does not support WebP encoding.
    if ((!blob || blob.type !== preferredFormat) && preferredFormat === 'image/webp') {
      blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
    }

    if (!blob) {
      throw new Error('Failed to encode compressed image blob.');
    }

    const actualMime: 'image/webp' | 'image/jpeg' =
      blob.type === 'image/webp' ? 'image/webp' : 'image/jpeg';
    return { blob, mimeType: actualMime, width, height };
  } finally {
    bitmap.close();
  }
}

async function loadImageElement(file: Blob): Promise<HTMLImageElement> {
  const objectUrl = URL.createObjectURL(file);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new InvalidFileTypeError('Failed to decode image file.'));
      img.src = objectUrl;
    });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function compressWithDomCanvas(
  file: Blob,
  maxDimension: number,
  quality: number,
  preferredFormat: 'image/webp' | 'image/jpeg',
): Promise<{ blob: Blob; mimeType: 'image/webp' | 'image/jpeg'; width: number; height: number }> {
  const img = await loadImageElement(file);
  const srcWidth = img.naturalWidth || img.width;
  const srcHeight = img.naturalHeight || img.height;
  const { width, height } = computeTargetDimensions(srcWidth, srcHeight, maxDimension);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not acquire 2D context on HTMLCanvasElement.');
  }
  ctx.drawImage(img, 0, 0, width, height);

  let blob = await canvasToBlob(canvas, preferredFormat, quality);
  if ((!blob || blob.type !== preferredFormat) && preferredFormat === 'image/webp') {
    blob = await canvasToBlob(canvas, 'image/jpeg', quality);
  }
  if (!blob) {
    throw new Error('Failed to encode compressed image blob.');
  }

  const actualMime: 'image/webp' | 'image/jpeg' =
    blob.type === 'image/webp' ? 'image/webp' : 'image/jpeg';
  return { blob, mimeType: actualMime, width, height };
}

/**
 * Browser-side compression, resizing, WebP conversion, and EXIF/GPS metadata stripping helper.
 * Uses `OffscreenCanvas` when available and falls back cleanly to HTML5 `<canvas>`.
 * Always returns raw binary bytes (`Uint8Array` + `Blob`), never Base64.
 */
export async function prepareBlobUpload(
  file: File | Blob,
  options?: PrepareUploadOptions,
): Promise<PreparedBlobUpload> {
  const maxDimension = options?.maxDimension ?? DEFAULT_MAX_DIMENSION;
  const quality = options?.quality ?? DEFAULT_QUALITY;
  const preferredFormat = options?.preferredFormat ?? 'image/webp';
  const maxInputSizeBytes = options?.maxInputSizeBytes ?? DEFAULT_MAX_INPUT_SIZE_BYTES;

  if (!Number.isFinite(maxDimension) || maxDimension < 1) {
    throw new ValidationError('maxDimension must be a positive number.');
  }
  if (!Number.isFinite(quality) || quality <= 0 || quality > 1) {
    throw new ValidationError('quality must be between 0 (exclusive) and 1 (inclusive).');
  }
  if (!file || typeof file.arrayBuffer !== 'function') {
    throw new InvalidFileTypeError('Expected a valid File or Blob image input.');
  }
  if (file.size === 0) {
    throw new InvalidFileTypeError('Image file is empty.');
  }
  if (file.size > maxInputSizeBytes) {
    throw new PayloadTooLargeError(
      `Raw image file (${file.size} bytes) exceeds pre-compression limit (${maxInputSizeBytes} bytes).`,
      { sizeBytes: file.size, maxInputSizeBytes },
    );
  }

  const mime = (file.type || '').toLowerCase();
  if (!mime.startsWith('image/')) {
    throw new InvalidFileTypeError(`File MIME type "${file.type || 'unknown'}" is not an image.`);
  }
  if (mime === 'image/svg+xml' || mime.includes('svg')) {
    throw new InvalidFileTypeError(
      'SVG images (image/svg+xml) are blocked by default to prevent stored XSS attacks.',
      { detectedType: 'image/svg+xml' },
    );
  }

  const hasOffscreen =
    typeof OffscreenCanvas !== 'undefined' && typeof createImageBitmap === 'function';

  let result: { blob: Blob; mimeType: 'image/webp' | 'image/jpeg'; width: number; height: number };
  if (hasOffscreen) {
    result = await compressWithOffscreenCanvas(file, maxDimension, quality, preferredFormat);
  } else if (typeof document !== 'undefined') {
    result = await compressWithDomCanvas(file, maxDimension, quality, preferredFormat);
  } else {
    throw new Error(
      'No Canvas implementation available. `prepareBlobUpload` must be executed in a browser environment.',
    );
  }

  const buffer = await result.blob.arrayBuffer();
  const data = new Uint8Array(buffer);
  const rawName = 'name' in file && typeof file.name === 'string' ? file.name : 'image';
  const originalName = replaceExtension(rawName, result.mimeType);

  return {
    data,
    blob: result.blob,
    mimeType: result.mimeType,
    originalName,
    width: result.width,
    height: result.height,
    sizeBytes: data.byteLength,
  };
}

/**
 * Uploads a prepared binary image using `FormData` (default) or raw binary body.
 * Never Base64-encodes the payload.
 */
export async function uploadPreparedImage(
  url: string,
  prepared: PreparedBlobUpload,
  options?: UploadPreparedOptions,
): Promise<Response> {
  const method = options?.method ?? 'POST';
  const mode = options?.mode ?? 'multipart';
  const headers: Record<string, string> = { ...(options?.headers ?? {}) };

  let body: BodyInit;
  if (mode === 'binary') {
    headers['Content-Type'] = prepared.mimeType;
    headers['X-Original-Name'] = prepared.originalName;
    if (options?.ownerId !== undefined) headers['X-Owner-Id'] = options.ownerId;
    const copy = new Uint8Array(prepared.data.byteLength);
    copy.set(prepared.data);
    body = copy;
  } else {
    const formData = new FormData();
    formData.append(options?.fieldName ?? 'file', prepared.blob, prepared.originalName);
    if (options?.ownerId !== undefined) formData.append('ownerId', options.ownerId);
    if (options?.tags !== undefined) formData.append('tags', JSON.stringify(options.tags));
    if (options?.metadata !== undefined) {
      formData.append('metadata', JSON.stringify(options.metadata));
    }
    body = formData;
  }

  return fetch(url, {
    method,
    headers,
    body,
    signal: options?.signal,
    credentials: options?.credentials,
  });
}

export type {
  PrepareUploadOptions,
  PreparedBlobUpload,
  UploadPreparedOptions,
} from '../shared/types.js';
