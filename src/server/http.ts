import type { HeaderMap, ImageMetadata, ImageRecord, ServeOptions } from '../shared/types.js';
import { sanitizeFilename } from '../shared/validation.js';

export const DEFAULT_CACHE_CONTROL = 'public, max-age=31536000, immutable';
export const DEFAULT_IMAGE_CSP = "default-src 'none'; img-src 'self'; sandbox";

export interface BuildSecurityHeadersOptions {
  cacheControl?: string;
  disposition?: 'inline' | 'attachment';
  includeContentLength?: boolean;
}

export interface NodeLikeServerResponse {
  statusCode: number;
  setHeader(name: string, value: string | number | readonly string[]): void;
  end(chunk?: Uint8Array): void;
}

/**
 * Builds hardened HTTP security headers for serving stored images safely.
 */
export function buildSecurityHeaders(
  record: ImageMetadata,
  options?: BuildSecurityHeadersOptions,
): Record<string, string> {
  const disposition = options?.disposition ?? 'inline';
  const safeName = sanitizeFilename(record.originalName, record.mimeType);
  const headers: Record<string, string> = {
    'Content-Type': record.mimeType,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': DEFAULT_IMAGE_CSP,
    'Content-Disposition': `${disposition}; filename="${safeName}"`,
    'Cache-Control': options?.cacheControl ?? DEFAULT_CACHE_CONTROL,
    ETag: `"${record.sha256}"`,
  };

  if (options?.includeContentLength !== false) {
    headers['Content-Length'] = String(record.sizeBytes);
  }

  return headers;
}

export function getHeaderValue(headers: HeaderMap | undefined, name: string): string | null {
  if (!headers) return null;
  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    return headers.get(name);
  }
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) {
      if (Array.isArray(value)) return value.join(', ');
      return value ?? null;
    }
  }
  return null;
}

function normalizeEtagToken(token: string): string {
  const trimmed = token.trim();
  const stripped = trimmed.startsWith('W/') || trimmed.startsWith('w/') ? trimmed.slice(2).trim() : trimmed;
  return stripped.replace(/^"|"$/g, '');
}

/**
 * RFC 9110 weak-comparison matching for `If-None-Match` against an image SHA-256 ETag.
 */
export function matchesIfNoneMatch(
  sha256: string,
  ifNoneMatchHeader: string | null | undefined,
): boolean {
  if (!ifNoneMatchHeader) return false;
  const trimmed = ifNoneMatchHeader.trim();
  if (!trimmed) return false;
  if (trimmed === '*') return true;

  const target = normalizeEtagToken(sha256);
  for (const candidate of trimmed.split(',')) {
    const clean = normalizeEtagToken(candidate);
    if (clean === '*' || clean === target) {
      return true;
    }
  }
  return false;
}

/**
 * Creates a Web Standard `Response` with all security headers and `304 Not Modified` support.
 */
export function createImageResponse(record: ImageRecord, options?: ServeOptions): Response {
  const headersObj = options?.headers ?? options?.request?.headers;
  const ifNoneMatch = getHeaderValue(headersObj, 'if-none-match');
  const isNotModified = matchesIfNoneMatch(record.sha256, ifNoneMatch);

  const responseHeaders = buildSecurityHeaders(record, {
    cacheControl: options?.cacheControl,
    disposition: options?.disposition,
    includeContentLength: !isNotModified,
  });

  if (isNotModified) {
    return new Response(null, { status: 304, headers: responseHeaders });
  }

  const body = new Uint8Array(record.data.byteLength);
  body.set(record.data);

  return new Response(body, {
    status: 200,
    headers: responseHeaders,
  });
}

/**
 * Writes a hardened image response directly to a Node.js / Express `ServerResponse`.
 */
export function writeNodeImageResponse(
  res: NodeLikeServerResponse,
  record: ImageRecord,
  reqHeaders?: Record<string, string | string[] | undefined>,
  options?: BuildSecurityHeadersOptions,
): void {
  const ifNoneMatch = getHeaderValue(reqHeaders, 'if-none-match');
  const isNotModified = matchesIfNoneMatch(record.sha256, ifNoneMatch);

  const headers = buildSecurityHeaders(record, {
    ...options,
    includeContentLength: !isNotModified,
  });

  for (const [key, value] of Object.entries(headers)) {
    res.setHeader(key, value);
  }

  if (isNotModified) {
    res.statusCode = 304;
    res.end();
    return;
  }

  res.statusCode = 200;
  res.end(record.data);
}
