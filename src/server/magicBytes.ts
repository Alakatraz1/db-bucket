import { InvalidFileTypeError } from '../shared/errors.js';
import {
  ALLOWED_IMAGE_MIME_TYPES,
  type AllowedImageMimeType,
  type ImageDimensions,
} from '../shared/types.js';

function startsWithAscii(bytes: Uint8Array, prefix: string, offset = 0): boolean {
  if (bytes.byteLength < offset + prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (bytes[offset + i] !== prefix.charCodeAt(i)) return false;
  }
  return true;
}

function looksLikeActiveTextPayload(bytes: Uint8Array): string | null {
  // Skip UTF-8 BOM and leading ASCII whitespace.
  let offset = 0;
  if (bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    offset = 3;
  }
  while (offset < Math.min(bytes.byteLength, 64)) {
    const b = bytes[offset];
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) {
      offset++;
    } else {
      break;
    }
  }

  const sliceLen = Math.min(bytes.byteLength - offset, 256);
  if (sliceLen <= 0) return null;

  let head = '';
  for (let i = 0; i < sliceLen; i++) {
    head += String.fromCharCode(bytes[offset + i]!);
  }
  const lower = head.toLowerCase();

  if (lower.startsWith('<svg') || lower.includes('<svg')) {
    return 'image/svg+xml';
  }
  if (lower.startsWith('<?xml')) {
    return 'application/xml';
  }
  if (lower.startsWith('<!doctype html') || lower.startsWith('<html') || lower.includes('<script')) {
    return 'text/html';
  }
  if (lower.startsWith('<?php') || lower.startsWith('#!/')) {
    return 'text/x-script';
  }
  return null;
}

/**
 * Inspects raw magic bytes (file signature) to detect an allowed raster image type.
 * Returns null if the signature does not match JPEG, PNG, WebP, or GIF.
 */
export function detectImageMimeType(bytes: Uint8Array): AllowedImageMimeType | null {
  if (bytes.byteLength < 3) return null;

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }

  // GIF: GIF87a or GIF89a
  if (
    bytes.byteLength >= 6 &&
    (startsWithAscii(bytes, 'GIF87a') || startsWithAscii(bytes, 'GIF89a'))
  ) {
    return 'image/gif';
  }

  // WebP: RIFF????WEBP
  if (
    bytes.byteLength >= 12 &&
    startsWithAscii(bytes, 'RIFF', 0) &&
    startsWithAscii(bytes, 'WEBP', 8)
  ) {
    return 'image/webp';
  }

  return null;
}

/**
 * Strictly validates that the raw binary buffer begins with allowed raster image magic bytes.
 * Explicitly blocks SVG, XML, HTML, PHP, and executable script payloads.
 */
export function assertValidImageMagicBytes(
  bytes: Uint8Array,
  allowedMimeTypes: readonly AllowedImageMimeType[] = ALLOWED_IMAGE_MIME_TYPES,
): AllowedImageMimeType {
  if (bytes.byteLength === 0) {
    throw new InvalidFileTypeError('Image payload is empty.');
  }

  const detected = detectImageMimeType(bytes);
  if (!detected) {
    const suspicious = looksLikeActiveTextPayload(bytes);
    if (suspicious === 'image/svg+xml') {
      throw new InvalidFileTypeError(
        'SVG images (image/svg+xml) are blocked by default to prevent stored XSS attacks.',
        { detectedType: suspicious },
      );
    }
    if (suspicious) {
      throw new InvalidFileTypeError(
        `Rejected disguised or unsupported payload (${suspicious}). Only raster images are allowed.`,
        { detectedType: suspicious },
      );
    }
    throw new InvalidFileTypeError(
      'File signature (magic bytes) does not match an allowed raster image format (JPEG, PNG, WebP, GIF).',
    );
  }

  if (!allowedMimeTypes.includes(detected)) {
    throw new InvalidFileTypeError(`Image type "${detected}" is not enabled for this bucket.`, {
      detectedType: detected,
      allowedMimeTypes: [...allowedMimeTypes],
    });
  }

  return detected;
}

function readUInt16BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset]! << 8) | bytes[offset + 1]!) >>> 0;
}

function readUInt16LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! | (bytes[offset + 1]! << 8)) >>> 0;
}

function readUInt24LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16)) >>> 0;
}

function readUInt32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset]! << 24) |
      (bytes[offset + 1]! << 16) |
      (bytes[offset + 2]! << 8) |
      bytes[offset + 3]!) >>>
    0
  );
}

/**
 * Extracts image width and height directly from binary headers with zero dependencies.
 */
export function extractImageDimensions(
  bytes: Uint8Array,
  mimeType: AllowedImageMimeType,
): ImageDimensions | undefined {
  if (mimeType === 'image/png') {
    // PNG IHDR chunk starts at byte 8 (length 4, 'IHDR' 4, width 4, height 4).
    if (bytes.byteLength >= 24 && startsWithAscii(bytes, 'IHDR', 12)) {
      const width = readUInt32BE(bytes, 16);
      const height = readUInt32BE(bytes, 20);
      if (width > 0 && height > 0) return { width, height };
    }
    return undefined;
  }

  if (mimeType === 'image/gif') {
    if (bytes.byteLength >= 10) {
      const width = readUInt16LE(bytes, 6);
      const height = readUInt16LE(bytes, 8);
      if (width > 0 && height > 0) return { width, height };
    }
    return undefined;
  }

  if (mimeType === 'image/webp') {
    if (bytes.byteLength < 20) return undefined;
    const chunk = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
    if (chunk === 'VP8X' && bytes.byteLength >= 30) {
      const width = readUInt24LE(bytes, 24) + 1;
      const height = readUInt24LE(bytes, 27) + 1;
      if (width > 0 && height > 0) return { width, height };
    } else if (chunk === 'VP8L' && bytes.byteLength >= 25 && bytes[20] === 0x2f) {
      const b1 = bytes[21]!;
      const b2 = bytes[22]!;
      const b3 = bytes[23]!;
      const b4 = bytes[24]!;
      const width = 1 + (((b2 & 0x3f) << 8) | b1);
      const height = 1 + (((b4 & 0x0f) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6));
      if (width > 0 && height > 0) return { width, height };
    } else if (chunk === 'VP8 ' && bytes.byteLength >= 30) {
      if (bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
        const width = readUInt16LE(bytes, 26) & 0x3fff;
        const height = readUInt16LE(bytes, 28) & 0x3fff;
        if (width > 0 && height > 0) return { width, height };
      }
    }
    return undefined;
  }

  if (mimeType === 'image/jpeg') {
    let offset = 2;
    while (offset + 4 < bytes.byteLength) {
      if (bytes[offset] !== 0xff) {
        offset++;
        continue;
      }
      // Skip fill bytes 0xFF.
      while (offset < bytes.byteLength && bytes[offset] === 0xff) {
        offset++;
      }
      if (offset >= bytes.byteLength) break;
      const marker = bytes[offset]!;
      offset++;

      // Standalone markers without length field.
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        continue;
      }
      if (offset + 2 > bytes.byteLength) break;
      const segLen = readUInt16BE(bytes, offset);
      if (segLen < 2 || offset + segLen > bytes.byteLength) break;

      // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && segLen >= 7) {
        const height = readUInt16BE(bytes, offset + 3);
        const width = readUInt16BE(bytes, offset + 5);
        if (width > 0 && height > 0) return { width, height };
        return undefined;
      }
      offset += segLen;
    }
  }

  return undefined;
}
