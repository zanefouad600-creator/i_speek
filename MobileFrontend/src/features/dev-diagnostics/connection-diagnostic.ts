import { API_BASE_URL } from '@/lib/env';

/**
 * TEMPORARY development-only connectivity diagnostic.
 *
 * Uses raw `fetch` (works identically on Android Expo Go and Web) with NO
 * Authorization header and without touching token storage — so it can
 * never leak credentials, and the catalogue check deterministically
 * exercises the "not logged in" path. Remove this module (and its route)
 * once connectivity is confirmed.
 */

export interface ConnectionCheckResult {
  label: string;
  url: string;
  /** HTTP status, or null when the request never reached the server. */
  status: number | null;
  ok: boolean;
  latencyMs: number;
  body: string;
  interpretation: string;
}

const BODY_LIMIT = 600;

type CheckKind = 'health' | 'contents';

function interpret(kind: CheckKind, status: number): string {
  if (kind === 'health') {
    if (status === 200) {
      return 'Reachable — backend is ready.';
    }
    if (status === 503) {
      return 'Reachable — backend is NOT ready (503).';
    }
    return `Reachable — unexpected HTTP ${status}.`;
  }
  // Authenticated catalogue endpoint, probed WITHOUT a token on purpose.
  if (status === 401) {
    return 'Reachable — 401 is expected when not logged in (auth guard active).';
  }
  if (status === 200) {
    return 'Reachable — responded without a token (unexpected: catalogue should require login).';
  }
  return `Reachable — HTTP ${status} from the API (check the body).`;
}

async function probe(label: string, kind: CheckKind, url: string): Promise<ConnectionCheckResult> {
  const startedAt = performance.now();
  try {
    const response = await fetch(url, { headers: { Accept: 'application/json' } });
    const text = await response.text();
    return {
      label,
      url,
      status: response.status,
      ok: response.ok,
      latencyMs: Math.round(performance.now() - startedAt),
      body: text.slice(0, BODY_LIMIT),
      interpretation: interpret(kind, response.status),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      label,
      url,
      status: null,
      ok: false,
      latencyMs: Math.round(performance.now() - startedAt),
      body: message.slice(0, BODY_LIMIT),
      interpretation:
        'Connection failed — the request never got an HTTP response. Check the URL, network/TLS, and that the backend is up.',
    };
  }
}

/** Runs both probes sequentially against the currently configured API base URL. */
export async function runConnectionDiagnostics(): Promise<ConnectionCheckResult[]> {
  const baseUrl = API_BASE_URL.replace(/\/+$/, '');
  const health = await probe(
    'Readiness — GET /health/ready (public)',
    'health',
    `${baseUrl}/health/ready`,
  );
  const contents = await probe(
    'Catalogue — GET /contents (no token sent)',
    'contents',
    `${baseUrl}/contents?page=1&size=1`,
  );
  return [health, contents];
}
