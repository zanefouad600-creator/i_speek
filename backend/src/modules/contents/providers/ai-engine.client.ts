import { ProviderError, parseRetryAfterMs } from './provider-errors.js';

/** Shared HTTP helper for the external FastAPI AI Engine. */
export class AiEngineClient {
  constructor(
    private readonly baseUrl: string,
    private readonly timeoutMs: number,
    private readonly apiKey: string = '',
  ) {}

  private url(path: string): string {
    return `${this.baseUrl.replace(/\/$/, '')}${path}`;
  }

  /**
   * Internal service authentication. The key is only ever sent server-to-server
   * (NestJS -> FastAPI) and is never exposed to mobile clients.
   */
  private authHeaders(): Record<string, string> {
    return this.apiKey ? { 'X-API-Key': this.apiKey } : {};
  }

  private async fetchWithTimeout(
    path: string,
    init: RequestInit,
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const headers = new Headers(this.authHeaders());
    if (init.headers) {
      new Headers(init.headers).forEach((value, key) =>
        headers.set(key, value),
      );
    }
    try {
      return await fetch(this.url(path), {
        ...init,
        headers,
        signal: controller.signal,
      });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new ProviderError(
          `AI Engine request to ${path} timed out after ${this.timeoutMs}ms`,
          { code: 'PROVIDER_TIMEOUT' },
        );
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  private async toProviderError(response: Response): Promise<ProviderError> {
    let detail = `AI Engine responded with ${response.status}`;
    try {
      const body = (await response.json()) as { detail?: unknown };
      if (typeof body.detail === 'string') {
        detail = body.detail;
      }
    } catch {
      // Non-JSON error body; keep the status-based message.
    }
    return new ProviderError(detail, {
      status: response.status,
      retryAfterMs: parseRetryAfterMs(response.headers.get('retry-after')),
    });
  }

  async postBinary(path: string, payload: unknown): Promise<Buffer> {
    const response = await this.fetchWithTimeout(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      throw await this.toProviderError(response);
    }
    return Buffer.from(await response.arrayBuffer());
  }

  async postJson<T>(path: string, payload: unknown): Promise<T> {
    const response = await this.fetchWithTimeout(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      throw await this.toProviderError(response);
    }
    return (await response.json()) as T;
  }

  async postMultipart<T>(
    path: string,
    fields: Record<string, string>,
    file: {
      fieldName: string;
      filename: string;
      contentType: string;
      data: Buffer;
    },
  ): Promise<T> {
    const form = new FormData();
    for (const [name, value] of Object.entries(fields)) {
      form.append(name, value);
    }
    form.append(
      file.fieldName,
      new Blob([Uint8Array.from(file.data)], { type: file.contentType }),
      file.filename,
    );
    const response = await this.fetchWithTimeout(path, {
      method: 'POST',
      body: form,
    });
    if (!response.ok) {
      throw await this.toProviderError(response);
    }
    return (await response.json()) as T;
  }
}

export function aiEngineTimeoutMs(configured: number): number {
  // Page synthesis/alignment can legitimately exceed the generic API
  // timeout, so provider calls get at least two minutes.
  return Math.max(configured, 120_000);
}
