/** Broad class of failure. Transports map categories to status codes or exit codes. */
export type ErrorCategory =
  | 'validation'
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'limit'
  | 'timeout'
  | 'cancelled'
  | 'unavailable'
  | 'internal';

export interface ForgeErrorOptions {
  category?: ErrorCategory;
  /** Whether repeating the same operation later could succeed. */
  retryable?: boolean;
  /** Extra facts that are safe to show to a caller. Never put secrets here. */
  details?: Record<string, unknown>;
  /** What the reader can do about it. */
  hint?: string;
  cause?: unknown;
}

export interface SafeError {
  code: string;
  category: ErrorCategory;
  message: string;
  retryable: boolean;
  hint?: string;
  details?: Record<string, unknown>;
}

/** The one error type FORGE packages throw on purpose. `code` is stable; `message` is not. */
export class ForgeError extends Error {
  readonly code: string;
  readonly category: ErrorCategory;
  readonly retryable: boolean;
  readonly details: Record<string, unknown> | undefined;
  readonly hint: string | undefined;

  constructor(code: string, message: string, options: ForgeErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'ForgeError';
    this.code = code;
    this.category = options.category ?? 'internal';
    this.retryable = options.retryable ?? false;
    this.details = options.details;
    this.hint = options.hint;
  }

  toSafe(): SafeError {
    return {
      code: this.code,
      category: this.category,
      message: this.message,
      retryable: this.retryable,
      ...(this.hint === undefined ? {} : { hint: this.hint }),
      ...(this.details === undefined ? {} : { details: this.details }),
    };
  }
}

/** Matches by shape as well as identity, so two installed copies of core still interoperate. */
export function isForgeError(value: unknown): value is ForgeError {
  return (
    value instanceof ForgeError ||
    (value instanceof Error && value.name === 'ForgeError' && typeof (value as { code?: unknown }).code === 'string')
  );
}

/**
 * Turn anything thrown into something safe to send across a trust boundary.
 * Unknown errors lose their message, because it may contain paths, SQL or secrets.
 */
export function toSafeError(value: unknown): SafeError {
  if (isForgeError(value)) return value.toSafe();
  if (value instanceof Error && value.name === 'AbortError') {
    return { code: 'CANCELLED', category: 'cancelled', message: 'The operation was cancelled.', retryable: false };
  }
  return { code: 'INTERNAL', category: 'internal', message: 'An internal error occurred.', retryable: false };
}

export function errorMessage(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}
