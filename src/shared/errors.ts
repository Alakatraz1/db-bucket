export interface DbBucketErrorOptions {
  code: string;
  statusCode: number;
  details?: Record<string, unknown>;
  cause?: unknown;
}

export class DbBucketError extends Error {
  public readonly code: string;
  public readonly statusCode: number;
  public readonly details?: Record<string, unknown>;

  constructor(message: string, options: DbBucketErrorOptions) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = new.target.name;
    this.code = options.code;
    this.statusCode = options.statusCode;
    this.details = options.details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class InvalidFileTypeError extends DbBucketError {
  constructor(message = 'Unsupported or invalid image file type.', details?: Record<string, unknown>) {
    super(message, { code: 'INVALID_FILE_TYPE', statusCode: 415, details });
  }
}

export class PayloadTooLargeError extends DbBucketError {
  constructor(message = 'Image payload exceeds maximum allowed size.', details?: Record<string, unknown>) {
    super(message, { code: 'PAYLOAD_TOO_LARGE', statusCode: 413, details });
  }
}

export class UnauthorizedError extends DbBucketError {
  constructor(message = 'Not authorized to access this image resource.', details?: Record<string, unknown>) {
    super(message, { code: 'UNAUTHORIZED', statusCode: 403, details });
  }
}

export class NotFoundError extends DbBucketError {
  constructor(message = 'Image not found.', details?: Record<string, unknown>) {
    super(message, { code: 'NOT_FOUND', statusCode: 404, details });
  }
}

export class ValidationError extends DbBucketError {
  constructor(message = 'Invalid input parameter.', details?: Record<string, unknown>) {
    super(message, { code: 'VALIDATION_ERROR', statusCode: 400, details });
  }
}

export class RateLimitExceededError extends DbBucketError {
  public readonly retryAfterSeconds?: number;

  constructor(
    message = 'Upload rate limit exceeded. Please try again later.',
    retryAfterSeconds?: number,
    details?: Record<string, unknown>,
  ) {
    super(message, { code: 'RATE_LIMIT_EXCEEDED', statusCode: 429, details });
    this.retryAfterSeconds = retryAfterSeconds;
  }
}
