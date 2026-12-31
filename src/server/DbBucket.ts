import {
  DbBucketError,
  NotFoundError,
  RateLimitExceededError,
  UnauthorizedError,
  ValidationError,
} from '../shared/errors.js';
import {
  ALLOWED_IMAGE_MIME_TYPES,
  DEFAULT_MAX_FILE_SIZE_BYTES,
  type AllowedImageMimeType,
  type AuthorizeAction,
  type BinaryInput,
  type DbBucketAdapter,
  type DbBucketConfig,
  type ExportAllOptions,
  type ImageMetadata,
  type ImageRecord,
  type MigrateBucketOptions,
  type QueryOptions,
  type QueryResult,
  type ServeOptions,
  type UploadOptions,
} from '../shared/types.js';
import {
  assertValidId,
  sanitizeFilename,
  sanitizeMetadata,
  sanitizeOwnerId,
  sanitizeTags,
  validateQueryOptions,
} from '../shared/validation.js';
import { toBinaryBytes } from './binary.js';
import { computeSha256Hex, generateId } from './crypto.js';
import {
  buildSecurityHeaders,
  createImageResponse,
  DEFAULT_CACHE_CONTROL,
  getHeaderValue,
  matchesIfNoneMatch,
} from './http.js';
import { assertValidImageMagicBytes, extractImageDimensions } from './magicBytes.js';
import { exportAllImages, migrateBucket } from './migrations.js';

/**
 * Zero-bucket database image storage core.
 * Validates magic bytes, enforces size/dimension/rate limits, converts everything
 * to raw binary (never Base64), hashes with SHA-256, and serves hardened HTTP responses.
 */
export class DbBucket<TContext = unknown> {
  private readonly adapter: DbBucketAdapter;
  private readonly maxFileSizeBytes: number;
  private readonly allowedMimeTypes: readonly AllowedImageMimeType[];
  private readonly maxWidth?: number;
  private readonly maxHeight?: number;
  private readonly deduplicateByDefault: boolean;
  private readonly verifyIntegrity: boolean;
  private readonly authorize?: DbBucketConfig<TContext>['authorize'];
  private readonly rateLimit?: DbBucketConfig<TContext>['rateLimit'];
  private readonly idValidator?: (id: string) => boolean;
  private readonly idGenerator: () => string;
  private readonly defaultCacheControl: string;

  constructor(config: DbBucketConfig<TContext>) {
    this.adapter = config.adapter;
    this.maxFileSizeBytes = config.maxFileSizeBytes ?? DEFAULT_MAX_FILE_SIZE_BYTES;
    this.allowedMimeTypes = config.allowedMimeTypes ?? ALLOWED_IMAGE_MIME_TYPES;
    this.maxWidth = config.maxWidth;
    this.maxHeight = config.maxHeight;
    this.deduplicateByDefault = config.deduplicate ?? false;
    this.verifyIntegrity = config.verifyIntegrity ?? false;
    this.authorize = config.authorize;
    this.rateLimit = config.rateLimit;
    this.idValidator = config.idValidator;
    this.idGenerator = config.idGenerator ?? generateId;
    this.defaultCacheControl = config.defaultCacheControl ?? DEFAULT_CACHE_CONTROL;

    if (!Number.isFinite(this.maxFileSizeBytes) || this.maxFileSizeBytes <= 0) {
      throw new ValidationError('maxFileSizeBytes must be a positive number.');
    }
  }

  private async checkRateLimit(key: string, context: TContext | undefined): Promise<void> {
    if (!this.rateLimit) return;
    const res = await this.rateLimit(key, context);
    if (typeof res === 'boolean') {
      if (!res) throw new RateLimitExceededError();
      return;
    }
    if (!res.allowed) {
      throw new RateLimitExceededError(undefined, res.retryAfterSeconds);
    }
  }

  private async checkAuthorize(
    record: ImageMetadata,
    context: TContext | undefined,
    action: AuthorizeAction,
  ): Promise<void> {
    if (!this.authorize) return;
    const allowed = await this.authorize(record, context, action);
    if (!allowed) {
      throw new UnauthorizedError(`Not authorized to ${action} image "${record.id}".`);
    }
  }

  private async ensureIntegrity(record: ImageRecord): Promise<void> {
    if (!this.verifyIntegrity) return;
    const computed = await computeSha256Hex(record.data);
    if (computed !== record.sha256) {
      throw new DbBucketError(
        `Integrity verification failed for image "${record.id}".`,
        {
          code: 'INTEGRITY_CHECK_FAILED',
          statusCode: 500,
          details: { id: record.id },
        },
      );
    }
  }

  /**
   * Validates, hashes, sanitizes, and stores an image as raw binary bytes.
   */
  async upload(input: BinaryInput, options?: UploadOptions<TContext>): Promise<ImageMetadata> {
    const ownerId = sanitizeOwnerId(options?.ownerId);
    const rateKey = options?.rateLimitKey ?? ownerId ?? 'global';
    await this.checkRateLimit(rateKey, options?.context);

    // Pre-decode DoS guard + zero-Base64 binary conversion.
    const bytes = await toBinaryBytes(input, this.maxFileSizeBytes);

    // Strictly verify file signature via magic bytes (ignores client MIME / extension).
    const mimeType = assertValidImageMagicBytes(bytes, this.allowedMimeTypes);

    // Extract & optionally enforce image dimension bounds.
    const dimensions = extractImageDimensions(bytes, mimeType);
    if (dimensions) {
      if (this.maxWidth !== undefined && dimensions.width > this.maxWidth) {
        throw new ValidationError(
          `Image width (${dimensions.width}px) exceeds maximum allowed width (${this.maxWidth}px).`,
          { width: dimensions.width, maxWidth: this.maxWidth },
        );
      }
      if (this.maxHeight !== undefined && dimensions.height > this.maxHeight) {
        throw new ValidationError(
          `Image height (${dimensions.height}px) exceeds maximum allowed height (${this.maxHeight}px).`,
          { height: dimensions.height, maxHeight: this.maxHeight },
        );
      }
    }

    const sha256 = await computeSha256Hex(bytes);
    const originalName = sanitizeFilename(options?.originalName, mimeType);
    const tags = sanitizeTags(options?.tags);
    const metadata = sanitizeMetadata(options?.metadata);

    const shouldDedupe = options?.deduplicate ?? this.deduplicateByDefault;
    if (shouldDedupe) {
      const existing = await this.adapter.findByHash(sha256, ownerId);
      if (existing) {
        return existing;
      }
    }

    const id =
      options?.id !== undefined
        ? assertValidId(options.id, this.idValidator)
        : this.idGenerator();
    assertValidId(id, this.idValidator);

    const now = new Date();
    const record: ImageRecord = {
      id,
      mimeType,
      sizeBytes: bytes.byteLength,
      sha256,
      originalName,
      ...(dimensions ? { width: dimensions.width, height: dimensions.height } : {}),
      ...(ownerId !== undefined ? { ownerId } : {}),
      tags,
      metadata,
      createdAt: now,
      updatedAt: now,
      data: bytes,
    };

    return this.adapter.insert(record);
  }

  /**
   * Retrieves image metadata WITHOUT loading the raw binary blob from the database.
   */
  async getMetadata(id: string, context?: TContext): Promise<ImageMetadata> {
    const validId = assertValidId(id, this.idValidator);
    const meta = await this.adapter.findMetadataById(validId);
    if (!meta) {
      throw new NotFoundError(`Image "${validId}" not found.`);
    }
    await this.checkAuthorize(meta, context, 'get');
    return meta;
  }

  /**
   * Retrieves full image record including raw binary data.
   */
  async get(id: string, context?: TContext): Promise<ImageRecord> {
    const validId = assertValidId(id, this.idValidator);
    const record = await this.adapter.findById(validId);
    if (!record) {
      throw new NotFoundError(`Image "${validId}" not found.`);
    }
    await this.checkAuthorize(record, context, 'get');
    await this.ensureIntegrity(record);
    return record;
  }

  /**
   * Returns a hardened Web Standard `Response` with anti-XSS, anti-sniffing, and caching headers.
   * Checks `If-None-Match` against metadata ETag first so 304 responses skip loading the binary blob!
   */
  async serve(id: string, options?: ServeOptions, context?: TContext): Promise<Response> {
    const validId = assertValidId(id, this.idValidator);
    const meta = await this.adapter.findMetadataById(validId);
    if (!meta) {
      throw new NotFoundError(`Image "${validId}" not found.`);
    }
    await this.checkAuthorize(meta, context, 'serve');

    const cacheControl = options?.cacheControl ?? this.defaultCacheControl;
    const reqHeaders = options?.headers ?? options?.request?.headers;
    const ifNoneMatch = getHeaderValue(reqHeaders, 'if-none-match');
    if (matchesIfNoneMatch(meta.sha256, ifNoneMatch)) {
      const headers = buildSecurityHeaders(meta, {
        cacheControl,
        disposition: options?.disposition,
        includeContentLength: false,
      });
      return new Response(null, { status: 304, headers });
    }

    const record = await this.adapter.findById(validId);
    if (!record) {
      throw new NotFoundError(`Image "${validId}" not found.`);
    }
    await this.ensureIntegrity(record);

    return createImageResponse(record, {
      ...options,
      cacheControl,
    });
  }

  /**
   * Queries image metadata with cursor-based pagination (never loads binary blobs).
   */
  async query(options?: QueryOptions): Promise<QueryResult> {
    const normalized = validateQueryOptions(options, this.idValidator);
    return this.adapter.query(normalized);
  }

  /**
   * Deletes an image after validating ID and running the authorization hook.
   */
  async delete(id: string, context?: TContext): Promise<boolean> {
    const validId = assertValidId(id, this.idValidator);
    const meta = await this.adapter.findMetadataById(validId);
    if (!meta) {
      throw new NotFoundError(`Image "${validId}" not found.`);
    }
    await this.checkAuthorize(meta, context, 'delete');
    return this.adapter.delete(validId);
  }

  /**
   * Streams all images via cursor pagination for painless migration to S3 / Cloudflare R2.
   */
  exportAll(options?: ExportAllOptions): AsyncGenerator<ImageRecord, void, unknown> {
    return exportAllImages(this.adapter, options);
  }

  /**
   * Migrates every image in this bucket to an external destination writer.
   */
  migrateTo(
    writer: (record: ImageRecord) => Promise<void>,
    options?: MigrateBucketOptions,
  ): Promise<{ processed: number; totalBytes: number }> {
    return migrateBucket(this.adapter, writer, options);
  }
}
