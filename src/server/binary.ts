import { InvalidFileTypeError, PayloadTooLargeError } from '../shared/errors.js';
import type { BinaryInput } from '../shared/types.js';

const BASE64_REGEX = /^[A-Za-z0-9+/]*={0,2}$/;
const MAX_DATA_URL_PREFIX_LENGTH = 128;

function extractBase64Payload(raw: string, maxFileSizeBytes: number): string {
  // Fast pre-check before touching or copying the string.
  const maxBase64Chars = Math.ceil(maxFileSizeBytes / 3) * 4;
  // Allow modest headroom only for Data URL prefix + line breaks before strict post-strip check.
  const roughMaxLength = maxBase64Chars + MAX_DATA_URL_PREFIX_LENGTH + Math.ceil(maxBase64Chars / 64) * 2;
  if (raw.length > roughMaxLength) {
    throw new PayloadTooLargeError(
      `Encoded payload exceeds maximum allowed size (${maxFileSizeBytes} bytes).`,
      { maxFileSizeBytes },
    );
  }

  let payload = raw.trim();
  if (payload.startsWith('data:')) {
    const commaIdx = payload.indexOf(',');
    if (commaIdx === -1 || commaIdx > MAX_DATA_URL_PREFIX_LENGTH) {
      throw new InvalidFileTypeError('Malformed data URL payload.');
    }
    const header = payload.slice(0, commaIdx).toLowerCase();
    if (!header.includes(';base64')) {
      throw new InvalidFileTypeError(
        'Non-base64 data URLs (such as inline SVG/text data URLs) are rejected.',
      );
    }
    payload = payload.slice(commaIdx + 1);
  }

  // Strip ASCII whitespace from base64 payload (e.g. MIME-wrapped base64).
  const compact = payload.replace(/[\r\n\t ]+/g, '');
  if (compact.length === 0) {
    throw new InvalidFileTypeError('Image payload is empty.');
  }

  if (compact.length > maxBase64Chars) {
    throw new PayloadTooLargeError(
      `Encoded payload exceeds maximum allowed size (${maxFileSizeBytes} bytes).`,
      { maxFileSizeBytes },
    );
  }

  if (compact.length % 4 !== 0 || !BASE64_REGEX.test(compact)) {
    throw new InvalidFileTypeError('Invalid base64 encoding in image payload.');
  }

  const padding = compact.endsWith('==') ? 2 : compact.endsWith('=') ? 1 : 0;
  const decodedLength = Math.floor((compact.length * 3) / 4) - padding;
  if (decodedLength > maxFileSizeBytes) {
    throw new PayloadTooLargeError(
      `Decoded image size (${decodedLength} bytes) exceeds maximum allowed size (${maxFileSizeBytes} bytes).`,
      { sizeBytes: decodedLength, maxFileSizeBytes },
    );
  }

  return compact;
}

function decodeBase64ToBytes(base64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(base64, 'base64');
    return new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  }
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/**
 * Converts Base64/Data URL, Blob, ArrayBuffer, or TypedArray input to a raw Uint8Array.
 * Enforces `maxFileSizeBytes` BEFORE decoding or allocating full buffers.
 */
export async function toBinaryBytes(
  input: BinaryInput,
  maxFileSizeBytes: number,
): Promise<Uint8Array> {
  let bytes: Uint8Array;

  if (typeof input === 'string') {
    const base64 = extractBase64Payload(input, maxFileSizeBytes);
    bytes = decodeBase64ToBytes(base64);
  } else if (typeof Blob !== 'undefined' && input instanceof Blob) {
    if (input.size > maxFileSizeBytes) {
      throw new PayloadTooLargeError(
        `Image size (${input.size} bytes) exceeds maximum allowed size (${maxFileSizeBytes} bytes).`,
        { sizeBytes: input.size, maxFileSizeBytes },
      );
    }
    if (input.size === 0) {
      throw new InvalidFileTypeError('Image payload is empty.');
    }
    const buf = await input.arrayBuffer();
    bytes = new Uint8Array(buf);
  } else if (input instanceof ArrayBuffer) {
    if (input.byteLength > maxFileSizeBytes) {
      throw new PayloadTooLargeError(
        `Image size (${input.byteLength} bytes) exceeds maximum allowed size (${maxFileSizeBytes} bytes).`,
        { sizeBytes: input.byteLength, maxFileSizeBytes },
      );
    }
    bytes = new Uint8Array(input.slice(0));
  } else if (ArrayBuffer.isView(input)) {
    if (input.byteLength > maxFileSizeBytes) {
      throw new PayloadTooLargeError(
        `Image size (${input.byteLength} bytes) exceeds maximum allowed size (${maxFileSizeBytes} bytes).`,
        { sizeBytes: input.byteLength, maxFileSizeBytes },
      );
    }
    const copy = new Uint8Array(input.byteLength);
    copy.set(new Uint8Array(input.buffer, input.byteOffset, input.byteLength));
    bytes = copy;
  } else {
    throw new InvalidFileTypeError('Unsupported image input type.');
  }

  if (bytes.byteLength === 0) {
    throw new InvalidFileTypeError('Image payload is empty.');
  }

  if (bytes.byteLength > maxFileSizeBytes) {
    throw new PayloadTooLargeError(
      `Decoded image size (${bytes.byteLength} bytes) exceeds maximum allowed size (${maxFileSizeBytes} bytes).`,
      { sizeBytes: bytes.byteLength, maxFileSizeBytes },
    );
  }

  return bytes;
}

/**
 * Converts a Uint8Array to a Node Buffer when available, or returns a Uint8Array copy.
 */
export function toBufferOrBytes(bytes: Uint8Array): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  return new Uint8Array(bytes);
}
