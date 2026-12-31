export const ALLOWED_IMAGE_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
] as const;

export type AllowedImageMimeType = (typeof ALLOWED_IMAGE_MIME_TYPES)[number];

/** Default server-side payload limit: 512 KB. */
export const DEFAULT_MAX_FILE_SIZE_BYTES = 512 * 1024;

export interface ImageDimensions {
  width: number;
  height: number;
}

export interface ImageMetadata {
  id: string;
  mimeType: AllowedImageMimeType;
  sizeBytes: number;
  sha256: string;
  originalName: string;
  width?: number;
  height?: number;
  ownerId?: string;
  tags: string[];
  metadata: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

export interface ImageRecord extends ImageMetadata {
  data: Uint8Array;
}

export type BinaryInput = Uint8Array | ArrayBuffer | ArrayBufferView | string | Blob;

export interface UploadOptions<TContext = unknown> {
  originalName?: string;
  ownerId?: string;
  tags?: string[];
  metadata?: Record<string, unknown>;
  deduplicate?: boolean;
  rateLimitKey?: string;
  context?: TContext;
  id?: string;
}

export interface QueryOptions {
  tags?: string[];
  ownerId?: string;
  mimeType?: AllowedImageMimeType;
  limit?: number;
  cursor?: string;
}

export interface NormalizedQueryOptions {
  tags?: string[];
  ownerId?: string;
  mimeType?: AllowedImageMimeType;
  limit: number;
  cursor?: string;
}

export interface QueryResult {
  items: ImageMetadata[];
  nextCursor: string | null;
}

export type HeaderMap = Headers | Record<string, string | string[] | undefined>;

export interface ServeOptions {
  request?: { headers: HeaderMap };
  headers?: HeaderMap;
  cacheControl?: string;
  disposition?: 'inline' | 'attachment';
}

export type AuthorizeAction = 'get' | 'delete' | 'serve';

export type AuthorizeFn<TContext = unknown> = (
  record: ImageMetadata,
  context: TContext | undefined,
  action: AuthorizeAction,
) => boolean | Promise<boolean>;

export type RateLimitResult = boolean | { allowed: boolean; retryAfterSeconds?: number };

export type RateLimitHook<TContext = unknown> = (
  key: string,
  context: TContext | undefined,
) => RateLimitResult | Promise<RateLimitResult>;

export interface DbBucketAdapter {
  insert(record: ImageRecord): Promise<ImageMetadata>;
  findById(id: string): Promise<ImageRecord | null>;
  findMetadataById(id: string): Promise<ImageMetadata | null>;
  findByHash(sha256: string, ownerId?: string): Promise<ImageMetadata | null>;
  query(options: NormalizedQueryOptions): Promise<QueryResult>;
  delete(id: string): Promise<boolean>;
}

export interface DbBucketConfig<TContext = unknown> {
  adapter: DbBucketAdapter;
  maxFileSizeBytes?: number;
  allowedMimeTypes?: readonly AllowedImageMimeType[];
  maxWidth?: number;
  maxHeight?: number;
  deduplicate?: boolean;
  verifyIntegrity?: boolean;
  authorize?: AuthorizeFn<TContext>;
  rateLimit?: RateLimitHook<TContext>;
  idValidator?: (id: string) => boolean;
  idGenerator?: () => string;
  defaultCacheControl?: string;
}

export interface ExportAllOptions {
  batchSize?: number;
  ownerId?: string;
  tags?: string[];
  mimeType?: AllowedImageMimeType;
}

export interface MigrationProgress {
  processed: number;
  totalBytes: number;
  lastId: string;
}

export interface MigrateBucketOptions extends ExportAllOptions {
  dryRun?: boolean;
  onProgress?: (stats: MigrationProgress) => void;
}

export interface PrepareUploadOptions {
  /** Maximum width or height in pixels (proportional downscale, default: 800). */
  maxDimension?: number;
  /** Output encoding quality from 0.1 to 1.0 (default: 0.75). */
  quality?: number;
  /** Preferred output format (default: 'image/webp', with automatic JPEG fallback). */
  preferredFormat?: 'image/webp' | 'image/jpeg';
  /** Maximum raw input file size before decoding (default: 20 MB). */
  maxInputSizeBytes?: number;
}

export interface PreparedBlobUpload {
  data: Uint8Array;
  blob: Blob;
  mimeType: 'image/webp' | 'image/jpeg';
  originalName: string;
  width: number;
  height: number;
  sizeBytes: number;
}

export interface UploadPreparedOptions {
  method?: 'POST' | 'PUT';
  mode?: 'multipart' | 'binary';
  fieldName?: string;
  headers?: Record<string, string>;
  ownerId?: string;
  tags?: string[];
  metadata?: Record<string, unknown>;
  signal?: AbortSignal;
  credentials?: RequestCredentials;
}
