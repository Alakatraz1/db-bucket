function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/**
 * Computes a lowercase hex SHA-256 digest using the standard Web Crypto API
 * (works across Node 18+, Deno, Bun, Cloudflare Workers, and Edge runtimes).
 */
export async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', toArrayBuffer(bytes));
  const hashBytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < hashBytes.length; i++) {
    hex += hashBytes[i]!.toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * Generates a cryptographically random UUID v4.
 */
export function generateId(): string {
  return globalThis.crypto.randomUUID();
}
