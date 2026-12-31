import { ValidationError } from './errors.js';
import {
  ALLOWED_IMAGE_MIME_TYPES,
  type AllowedImageMimeType,
  type NormalizedQueryOptions,
  type QueryOptions,
} from './types.js';

export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const OBJECT_ID_REGEX = /^[0-9a-f]{24}$/i;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_REGEX = /[\x00-\x1f\x7f]/g;
const MAX_FILENAME_LENGTH = 128;
const MAX_METADATA_KEYS = 50;
const MAX_METADATA_DEPTH = 4;
const MAX_TAGS = 32;
const MAX_TAG_LENGTH = 64;
const MAX_OWNER_ID_LENGTH = 128;
const MAX_QUERY_LIMIT = 100;
const DEFAULT_QUERY_LIMIT = 20;

const MIME_TO_EXT: Record<AllowedImageMimeType, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

export function extensionForMimeType(mimeType?: AllowedImageMimeType): string {
  return mimeType ? MIME_TO_EXT[mimeType] : 'bin';
}

export function isAllowedMimeType(value: unknown): value is AllowedImageMimeType {
  return typeof value === 'string' && (ALLOWED_IMAGE_MIME_TYPES as readonly string[]).includes(value);
}

export function isValidId(id: unknown, customValidator?: (value: string) => boolean): id is string {
  if (typeof id !== 'string') return false;
  if (id.length === 0 || id.length > 128) return false;
  if (CONTROL_CHARS_REGEX.test(id)) {
    CONTROL_CHARS_REGEX.lastIndex = 0;
    return false;
  }
  CONTROL_CHARS_REGEX.lastIndex = 0;
  if (customValidator) {
    return customValidator(id);
  }
  return UUID_REGEX.test(id) || OBJECT_ID_REGEX.test(id);
}

export function assertValidId(id: unknown, customValidator?: (value: string) => boolean): string {
  if (!isValidId(id, customValidator)) {
    throw new ValidationError('Invalid image ID format. Expected a valid UUID or ObjectId.');
  }
  return id;
}

/**
 * Sanitizes a user-supplied filename for safe use in Content-Disposition headers.
 * Strips directory paths, traversal sequences, quotes, semicolons, CR/LF, and control chars.
 */
export function sanitizeFilename(name?: string, mimeType?: AllowedImageMimeType): string {
  const fallback = `image.${extensionForMimeType(mimeType)}`;
  if (typeof name !== 'string') return fallback;

  // Strip control characters (including CR/LF/NUL) and normalize slashes.
  let cleaned = name.replace(CONTROL_CHARS_REGEX, '').trim();
  // Keep only the basename (after last / or \).
  const lastSlash = Math.max(cleaned.lastIndexOf('/'), cleaned.lastIndexOf('\\'));
  if (lastSlash >= 0) {
    cleaned = cleaned.slice(lastSlash + 1);
  }

  // Remove path traversal dots, quotes, semicolons, backslashes, and unsafe header chars.
  cleaned = cleaned
    .replace(/\.\.+/g, '.')
    .replace(/["';<>|:*?\\/]/g, '')
    .replace(/\s+/g, '_')
    .replace(/[^A-Za-z0-9._-]/g, '')
    .replace(/^\.+/, '')
    .trim();

  if (cleaned.length === 0 || cleaned === '.') {
    return fallback;
  }

  if (cleaned.length > MAX_FILENAME_LENGTH) {
    const dotIdx = cleaned.lastIndexOf('.');
    if (dotIdx > 0 && cleaned.length - dotIdx <= 10) {
      const ext = cleaned.slice(dotIdx);
      cleaned = cleaned.slice(0, MAX_FILENAME_LENGTH - ext.length) + ext;
    } else {
      cleaned = cleaned.slice(0, MAX_FILENAME_LENGTH);
    }
  }

  return cleaned || fallback;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function sanitizeValue(value: unknown, depth: number, maxDepth: number): unknown {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    if (typeof value === 'number' && !Number.isFinite(value)) {
      return null;
    }
    return value;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : new Date(value.getTime());
  }
  if (depth >= maxDepth) {
    return undefined;
  }
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (let i = 0; i < Math.min(value.length, 100); i++) {
      const sanitized = sanitizeValue(value[i], depth + 1, maxDepth);
      if (sanitized !== undefined) {
        out.push(sanitized);
      }
    }
    return out;
  }
  if (isPlainObject(value)) {
    return sanitizeObjectInternal(value, depth + 1, maxDepth);
  }
  return undefined;
}

function sanitizeObjectInternal(
  input: Record<string, unknown>,
  depth: number,
  maxDepth: number,
): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  let count = 0;

  for (const key of Object.keys(input)) {
    if (count >= MAX_METADATA_KEYS) break;

    // Neutralize prototype pollution keys and MongoDB operator/dot-path keys.
    if (FORBIDDEN_KEYS.has(key) || key.startsWith('$') || key.includes('.')) {
      continue;
    }
    const cleanKey = key.replace(CONTROL_CHARS_REGEX, '').trim();
    if (!cleanKey || FORBIDDEN_KEYS.has(cleanKey) || cleanKey.startsWith('$') || cleanKey.includes('.')) {
      continue;
    }

    const sanitized = sanitizeValue(input[key], depth, maxDepth);
    if (sanitized !== undefined) {
      Object.defineProperty(safe, cleanKey, {
        value: sanitized,
        writable: true,
        enumerable: true,
        configurable: true,
      });
      count++;
    }
  }

  return safe;
}

/**
 * Recursively strips prototype pollution keys (`__proto__`, `constructor`, `prototype`)
 * and MongoDB operator/dot-notation keys (`$gt`, `a.b`, etc.).
 */
export function sanitizeMetadata(
  input?: Record<string, unknown>,
  maxDepth = MAX_METADATA_DEPTH,
): Record<string, unknown> {
  if (input === undefined) return {};
  if (!isPlainObject(input)) {
    throw new ValidationError('Metadata must be a plain JSON-serializable object.');
  }
  return sanitizeObjectInternal(input, 0, maxDepth);
}

/**
 * Normalizes and sanitizes tag arrays (strips control chars, leading `$`, duplicates).
 */
export function sanitizeTags(tags?: string[]): string[] {
  if (tags === undefined) return [];
  if (!Array.isArray(tags)) {
    throw new ValidationError('Tags must be an array of strings.');
  }

  const seen = new Set<string>();
  const result: string[] = [];

  for (const raw of tags) {
    if (typeof raw !== 'string') continue;
    const cleaned = raw
      .replace(CONTROL_CHARS_REGEX, '')
      .trim()
      .replace(/^\$+/, '')
      .slice(0, MAX_TAG_LENGTH);

    if (!cleaned || FORBIDDEN_KEYS.has(cleaned)) continue;
    if (!seen.has(cleaned)) {
      seen.add(cleaned);
      result.push(cleaned);
      if (result.length >= MAX_TAGS) break;
    }
  }

  return result;
}

export function sanitizeOwnerId(ownerId?: string): string | undefined {
  if (ownerId === undefined) return undefined;
  if (typeof ownerId !== 'string') {
    throw new ValidationError('ownerId must be a string.');
  }
  const trimmed = ownerId.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > MAX_OWNER_ID_LENGTH) {
    throw new ValidationError(`ownerId must not exceed ${MAX_OWNER_ID_LENGTH} characters.`);
  }
  if (CONTROL_CHARS_REGEX.test(trimmed)) {
    CONTROL_CHARS_REGEX.lastIndex = 0;
    throw new ValidationError('ownerId contains invalid control characters.');
  }
  CONTROL_CHARS_REGEX.lastIndex = 0;
  if (trimmed.startsWith('$') || FORBIDDEN_KEYS.has(trimmed)) {
    throw new ValidationError('ownerId contains forbidden characters or reserved key names.');
  }
  return trimmed;
}

export function validateQueryOptions(
  options?: QueryOptions,
  customIdValidator?: (value: string) => boolean,
): NormalizedQueryOptions {
  if (!options) {
    return { limit: DEFAULT_QUERY_LIMIT };
  }

  let limit = DEFAULT_QUERY_LIMIT;
  if (options.limit !== undefined) {
    if (typeof options.limit !== 'number' || !Number.isInteger(options.limit) || options.limit < 1) {
      throw new ValidationError('Query limit must be a positive integer.');
    }
    limit = Math.min(options.limit, MAX_QUERY_LIMIT);
  }

  let mimeType: AllowedImageMimeType | undefined;
  if (options.mimeType !== undefined) {
    if (!isAllowedMimeType(options.mimeType)) {
      throw new ValidationError(`Unsupported mimeType filter: ${String(options.mimeType)}`);
    }
    mimeType = options.mimeType;
  }

  const cursor = options.cursor !== undefined ? assertValidId(options.cursor, customIdValidator) : undefined;
  const ownerId = sanitizeOwnerId(options.ownerId);
  const tags = options.tags !== undefined ? sanitizeTags(options.tags) : undefined;

  return {
    limit,
    ...(cursor !== undefined ? { cursor } : {}),
    ...(ownerId !== undefined ? { ownerId } : {}),
    ...(mimeType !== undefined ? { mimeType } : {}),
    ...(tags !== undefined && tags.length > 0 ? { tags } : {}),
  };
}
