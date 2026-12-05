import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

export const DEFAULT_REQUEST_ID_HEADER = 'x-request-id';
export const REQUEST_ID_CLS_KEY = 'requestId';

type RequestWithId = IncomingMessage & { id?: unknown };

/**
 * Reads an inbound correlation id or creates a new one.
 *
 * Both the HTTP logger and the CLS middleware call this helper. Whichever runs
 * first stores the value on `req.id`, so the other reuses it and the request id
 * stays consistent across logs and application context.
 */
export function resolveRequestId(
  req: IncomingMessage,
  headerName: string,
): string {
  const existing = (req as RequestWithId).id;

  if (typeof existing === 'string' && existing.length > 0) {
    return existing;
  }

  if (typeof existing === 'number') {
    const normalized = String(existing);
    (req as RequestWithId).id = normalized;
    return normalized;
  }

  const rawHeader = req.headers[headerName.toLowerCase()];
  const inboundId = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  const requestId = inboundId?.trim() || randomUUID();

  (req as RequestWithId).id = requestId;
  return requestId;
}
