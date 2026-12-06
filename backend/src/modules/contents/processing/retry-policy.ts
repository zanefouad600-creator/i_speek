import { ProviderError } from '../providers/provider-errors.js';

export type ProcessingErrorCode =
  | 'PROVIDER_RATE_LIMITED'
  | 'PROVIDER_UNAVAILABLE'
  | 'PROVIDER_TIMEOUT'
  | 'PROVIDER_BAD_REQUEST'
  | 'STORAGE_ERROR'
  | 'DATABASE_TRANSIENT'
  | 'OCR_REQUIRED'
  | 'ENCRYPTED_DOCUMENT'
  | 'EMPTY_DOCUMENT'
  | 'INVALID_ALIGNMENT'
  | 'CONFIGURATION_ERROR'
  | 'LEASE_LOST'
  | 'UNKNOWN';

export interface ClassifiedProcessingError {
  code: ProcessingErrorCode;
  retryable: boolean;
  message: string;
  retryAfterMs?: number;
}

const NON_RETRYABLE_CODES: ReadonlySet<string> = new Set([
  'OCR_REQUIRED',
  'ENCRYPTED_DOCUMENT',
  'EMPTY_DOCUMENT',
  'INVALID_ALIGNMENT',
  'PROVIDER_BAD_REQUEST',
  'CONFIGURATION_ERROR',
]);

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Undici surfaces network failures as `TypeError: fetch failed` with the
 * real errno code (ECONNREFUSED, ...) on the nested `cause`. Walk the
 * cause chain so those classify as provider-unavailable, not UNKNOWN.
 */
function collectErrorCode(error: unknown): unknown {
  let current: unknown = error;
  for (
    let depth = 0;
    depth < 5 && current !== null && current !== undefined;
    depth++
  ) {
    const code = (current as { code?: unknown })?.code;
    if (typeof code === 'string') {
      return code;
    }
    current = (current as { cause?: unknown })?.cause;
  }
  return (error as { code?: unknown })?.code;
}

/** Maps provider/storage/database failures onto stable processing codes. */
export function classifyProcessingError(
  error: unknown,
): ClassifiedProcessingError {
  const message = messageOf(error);

  if (error instanceof ProviderError) {
    if (error.code && NON_RETRYABLE_CODES.has(error.code)) {
      return {
        code: error.code as ProcessingErrorCode,
        retryable: false,
        message,
        retryAfterMs: error.retryAfterMs,
      };
    }
    if (error.status === 429) {
      return {
        code: 'PROVIDER_RATE_LIMITED',
        retryable: true,
        message,
        retryAfterMs: error.retryAfterMs,
      };
    }
    if (error.status !== undefined && error.status >= 500) {
      return {
        code: 'PROVIDER_UNAVAILABLE',
        retryable: true,
        message,
        retryAfterMs: error.retryAfterMs,
      };
    }
    if (error.status !== undefined && error.status >= 400) {
      return {
        code: 'PROVIDER_BAD_REQUEST',
        retryable: false,
        message,
      };
    }
    return { code: 'UNKNOWN', retryable: true, message };
  }

  const code = collectErrorCode(error);
  const name = error instanceof Error ? error.name : '';

  if (name === 'AbortError' || code === 'ETIMEDOUT' || code === 'TimeOut') {
    return { code: 'PROVIDER_TIMEOUT', retryable: true, message };
  }
  if (
    code === 'ECONNREFUSED' ||
    code === 'ECONNRESET' ||
    code === 'ENOTFOUND' ||
    code === 'EAI_AGAIN' ||
    code === 'UND_ERR_CONNECT_TIMEOUT' ||
    code === 'UND_ERR_SOCKET'
  ) {
    return { code: 'PROVIDER_UNAVAILABLE', retryable: true, message };
  }
  if (typeof code === 'string' && code.startsWith('P1')) {
    // Prisma connection/pool level errors are transient database failures.
    return { code: 'DATABASE_TRANSIENT', retryable: true, message };
  }
  if (
    /NoSuchBucket|NetworkingError|TimeoutError|SlowDown|ServiceUnavailable/i.test(
      `${String(code)} ${name} ${message}`,
    )
  ) {
    return { code: 'STORAGE_ERROR', retryable: true, message };
  }
  if (NON_RETRYABLE_CODES.has(String(code))) {
    return {
      code: code as ProcessingErrorCode,
      retryable: false,
      message,
    };
  }

  // Unknown failures may succeed on a later attempt; the stage max-attempts
  // bound keeps them from looping forever.
  return { code: 'UNKNOWN', retryable: true, message };
}

export interface BackoffOptions {
  baseMs: number;
  attempt: number;
  capMs?: number;
  jitterRatio?: number;
  retryAfterMs?: number;
  random?: () => number;
}

/**
 * Exponential backoff with jitter. `attempt` is 1-based (the attempt that
 * just failed). A provider Retry-After always wins over the computed delay.
 */
export function computeBackoffMs(options: BackoffOptions): number {
  if (options.retryAfterMs !== undefined) {
    return Math.max(0, Math.floor(options.retryAfterMs));
  }
  const capMs = options.capMs ?? 300_000;
  const jitterRatio = options.jitterRatio ?? 0.25;
  const random = options.random ?? Math.random;
  const exponential = options.baseMs * 2 ** Math.max(0, options.attempt - 1);
  const capped = Math.min(exponential, capMs);
  const jitter = capped * jitterRatio * random();
  return Math.floor(capped + jitter);
}

export function nextRetryDelayMs(
  classified: ClassifiedProcessingError,
  attempt: number,
  baseMs: number,
): number | null {
  if (!classified.retryable) {
    return null;
  }
  return computeBackoffMs({
    baseMs,
    attempt,
    retryAfterMs: classified.retryAfterMs,
  });
}
